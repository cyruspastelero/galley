// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { afterEach, beforeEach, expect, vi } from "vitest";
import { api } from "./api";
import { confluence } from "./confluence";
import { edit, scene } from "./mock";
import { link } from "./model";
import { button, Events, fill, openActions, test, transport, waitFor } from "./testDesk";

const site = "platform-team.atlassian.net";
const address = "https://" + site + "/wiki/spaces/ENG/pages/812/Overview";
const label = "Link original…";
const text = (selector: string) => document.querySelector(selector)?.textContent ?? "";
const input = () => document.querySelector<HTMLInputElement>('dialog input[name="page"]')!;
const sent: { route: string; body: Record<string, unknown> }[] = [];
let failPage = false;
let answer: Response | undefined;

async function open(path: string) {
  location.hash = link(path);
  await waitFor(() => expect(document.querySelector(".crumb")?.getAttribute("title")).toBe(path));
}
function mirror(enabled: boolean) {
  scene(enabled ? "synced" : "none");
  Events.stream.onmessage?.({ data: JSON.stringify({ type: "mirror", path: "" }) });
}
beforeEach(async () => {
  await transport("/__mock/scene?name=sites-mixed");
  mirror(true);
  await waitFor(() => button("Add to Confluence"));
  sent.length = 0;
  answer = undefined;
  failPage = false;
  vi.stubGlobal("fetch", async (request: string, init?: RequestInit) => {
    const route = new URL(request, location.href).pathname.slice("/__mock/".length);
    if (route === "confluence/page" && failPage) return Response.json({ error: "Page links unavailable." }, { status: 503 });
    if (init?.method === "POST") {
      sent.push({ route, body: JSON.parse(String(init.body)) });
      if (route === "confluence/original/link" && answer) return answer.clone();
    }
    return transport(request, init);
  });
});
afterEach(async () => {
  document.querySelector<HTMLButtonElement>('dialog [aria-label="Close"]')?.click();
  await waitFor(() => expect(document.querySelector("dialog")).toBeNull());
  vi.stubGlobal("fetch", transport);
  await open("Engineering/webhooks.md");
});

async function begin() {
  (await waitFor(() => button(label))).click();
  await waitFor(() => button("Check page"));
}
async function preview(url = address) {
  await begin();
  fill(input(), url);
  button("Check page").click();
  await waitFor(() => button("Link original"));
}

test("a detached My docs copy checks the exact page before saving a local link and never publishes or moves it", async () => {
  const path = "README.md";
  await open(path);
  await preview();
  const doc = await api.doc(path);
  const route = "confluence/original/link";
  const body = { path, baseHash: doc.hash, url: address };
  expect(sent).toEqual([{ route, body }]);
  expect((await confluence.page(path)).source).toBeUndefined();
  expect(text("dialog")).toContain(site);
  expect(text("dialog")).toContain("Engineering");
  expect(text("dialog")).toContain("Team handbook");
  expect(text("dialog")).toMatch(/v\d+/);
  expect(document.querySelector<HTMLAnchorElement>("dialog a")?.href).toContain("/812");
  const confirm = button("Link original");
  confirm.dispatchEvent(new MouseEvent("click", { detail: 2, bubbles: true }));
  expect(sent).toHaveLength(1);
  confirm.click();
  confirm.click();
  await waitFor(() => button("Update original"));
  expect(sent).toEqual([{ route, body }, { route, body: { ...body, approval: expect.any(String) } }]);
  expect((await api.doc(path)).markdown).toBe(doc.markdown);
  expect(text(".original")).toContain(site);
  button("Replace original…");
  button("Add to Confluence");
  expect(() => button(label)).toThrow();
  await openActions();
  expect(text("dialog")).not.toContain(label);
});

test("a legacy page link is fixed to its existing URL and can be reached from both menus without a mirror", async () => {
  mirror(false);
  await open("Engineering.md");
  await waitFor(() => button("Update page"));
  button("Document menu").click();
  const item = await waitFor(() => {
    const match = [...document.querySelectorAll<HTMLButtonElement>(".popup button")].find((item) => item.textContent === label);
    expect(match).toBeTruthy();
    return match!;
  });
  item.click();
  await waitFor(() => button("Check page"));
  expect(input().value).toBe("https://example.atlassian.net/wiki/pages/100");
  expect(input().readOnly).toBe(true);
  button("Check page").click();
  await waitFor(() => button("Link original"));
  button("Cancel").click();
  await openActions();
  const action = [...document.querySelectorAll<HTMLButtonElement>('dialog [role="option"]')].find((item) => item.textContent === label);
  expect(action).toBeTruthy();
  action!.click();
  (await waitFor(() => button("Check page"))).click();
  (await waitFor(() => button("Link original"))).click();
  await waitFor(() => button("Update original"));
  expect(sent).toHaveLength(3);
  expect(sent.every(({ body }) => body.url === "https://example.atlassian.net/wiki/pages/100")).toBe(true);
  expect(sent[0]?.body.approval).toBeUndefined();
  expect(() => button("Update page")).toThrow();
});

test("a changed file invalidates the preview and cannot be linked", async () => {
  const path = "Plans/search.md";
  await open(path);
  await preview();
  edit(path, "# Search rollout\n\nAn edit from another window.");
  Events.stream.onmessage?.({ data: JSON.stringify({ type: "changed", path }) });
  await waitFor(() => expect(text('dialog [role="alert"]')).toContain("changed"));
  expect(() => button("Link original")).toThrow();
  expect(sent).toHaveLength(1);
});

test("editing the URL discards the first preview and cancelling leaves the file detached", async () => {
  const path = "Plans/migration.md";
  await open(path);
  await preview();
  button("Back").click();
  await waitFor(() => button("Check page"));
  expect(input().value).toBe(address);
  expect(document.activeElement).toBe(input());
  fill(input(), address.replace("812", "813"));
  button("Check page").click();
  await waitFor(() => button("Link original"));
  expect(document.querySelector<HTMLAnchorElement>("dialog a")?.href).toContain("/813");
  button("Cancel").click();
  await waitFor(() => expect(document.querySelector("dialog")).toBeNull());
  expect(sent.map(({ body }) => body.approval)).toEqual([undefined, undefined]);
  expect((await confluence.page(path)).source).toBeUndefined();
});

test("an unavailable site and an unexpected site in the preview cannot become a link", async () => {
  await open("Engineering/auth.md");
  await begin();
  fill(input(), "https://unrelated.example.com/wiki/pages/812");
  button("Check page").click();
  await waitFor(() => expect(text('dialog [role="alert"]')).toContain("Confluence"));
  expect(sent).toHaveLength(0);
  answer = Response.json({
    site: "another.atlassian.net", url: "https://another.atlassian.net/wiki/pages/812",
    title: "Wrong page", pageId: "812", spaceId: "1", trail: [], version: 2, approval: "wrong",
  });
  fill(input(), address);
  button("Check page").click();
  await waitFor(() => expect(text('dialog [role="alert"]')).toContain("Unexpected server response"));
  expect(() => button("Link original")).toThrow();
  answer = Response.json({ error: "Connect the site first.", code: "not-connected" }, { status: 409 });
  button("Check page").click();
  await waitFor(() => expect(text('dialog [role="alert"]')).toContain("Connect the site first."));
  expect(document.querySelector<HTMLInputElement>('dialog input[name="site"]')?.value).toBe(site);
  expect(document.querySelector<HTMLInputElement>('dialog input[name="site"]')?.readOnly).toBe(true);
  button("Back").click();
  await waitFor(() => button("Check page"));
  expect(input().value).toBe(address);
  expect(document.activeElement).toBe(input());
  expect(sent.every(({ body }) => !("approval" in body))).toBe(true);
});

test("a different page on the same site cannot be offered as the original", async () => {
  await open("Engineering/rate-limits.md");
  answer = Response.json({
    site, url: address.replace("812", "910"), pageId: "910", spaceId: "1",
    title: "Other", trail: [], version: 2, approval: "wrong-page",
  });
  await begin();
  fill(input(), address);
  button("Check page").click();
  await waitFor(() => expect(text('dialog [role="alert"]')).toContain("Unexpected server response"));
  expect(() => button("Link original")).toThrow();
});

test("a rejected approval returns to the URL and requires another check", async () => {
  await open("Runbooks/on-call.md");
  await preview();
  answer = Response.json({ error: "The original changed.", code: "source-changed" }, { status: 409 });
  button("Link original").click();
  await waitFor(() => expect(text('dialog [role="alert"]')).toContain("The original changed."));
  expect(input().value).toBe(address);
  expect(document.activeElement).toBe(input());
  expect(() => button("Link original")).toThrow();
  answer = undefined;
  button("Check page").click();
  await waitFor(() => button("Link original"));
  expect(sent).toHaveLength(3);
  expect(sent[2]!.body.approval).toBeUndefined();
});

test("missing page metadata offers retry before linking and mirror pages never offer a local source", async () => {
  failPage = true;
  await open("Engineering/api.md");
  await waitFor(() => expect(text('main [role="alert"]')).toContain("Page links unavailable."));
  expect(() => button(label)).toThrow();
  failPage = false;
  button("Retry").click();
  await waitFor(() => button(label));
  await open("confluence/Overview/Weekly notes/Week 52.md");
  await waitFor(() => button("Update page"));
  expect(() => button(label)).toThrow();
  await openActions();
  expect(text("dialog")).not.toContain(label);
  expect(sent).toHaveLength(0);
});
