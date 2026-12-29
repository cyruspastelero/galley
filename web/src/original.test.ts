// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { afterEach, beforeEach, expect, vi } from "vitest";
import { confluence } from "./confluence";
import { scene } from "./mock";
import { link } from "./model";
import { button, Events, fill, openActions, test, transport, waitFor } from "./testDesk";

const team = "platform-team.atlassian.net";
const address = "https://" + team + "/wiki/spaces/ENG/pages/812/Overview";
const text = (selector: string) => document.querySelector(selector)?.textContent ?? "";
const calls: { route: string; query: URLSearchParams; body?: Record<string, unknown> }[] = [];
const sent = () => calls.filter((call) => call.body);
const sourceLink = () => document.querySelector<HTMLAnchorElement>(".original a");
let refuse: { code: string; error: string; approval?: string } | undefined;

async function open(path: string, title: string) {
  location.hash = link(path);
  await waitFor(() => expect(text("article h1")).toBe(title));
}

beforeEach(async () => {
  refuse = undefined;
  await transport("/__mock/scene?name=sites-mixed");
  scene("synced");
  Events.stream.onmessage?.({ data: JSON.stringify({ type: "mirror", path: "" }) });
  await open("README.md", "Team handbook");
  await waitFor(() => button("Add to Confluence"));
  calls.length = 0;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const { pathname: route, searchParams: query } = new URL(url, location.href);
    calls.push({ route, query, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (route.endsWith("/original") && refuse) {
      const error = refuse;
      refuse = undefined;
      return Response.json(error, { status: 409 });
    }
    return transport(url, init);
  });
});
afterEach(async () => {
  document.querySelector<HTMLButtonElement>('dialog [aria-label="Close"]')?.click();
  document.querySelector<HTMLButtonElement>('[aria-label="Close publish panel"]')?.click();
  await waitFor(() => expect(document.querySelector("dialog, .kit.publish")).toBeNull());
  vi.stubGlobal("fetch", transport);
});

async function importPage() {
  button("Import from Confluence").click();
  await waitFor(() => button("Import"));
  fill(document.querySelector<HTMLInputElement>('dialog input[name="page"]')!, address);
  button("Import").click();
  await waitFor(() => button("Done"));
  const result = document.querySelector<HTMLAnchorElement>('dialog a[href="#/overview.md"]');
  expect(result?.textContent).toBe("Overview");
  result!.click();
  await waitFor(() => expect(text("article h1")).toBe("Overview"));
  await waitFor(() => button("Update original"));
}
function panelButton(label: string) {
  const found = [...document.querySelectorAll<HTMLButtonElement>(".kit.publish button, dialog button")].find((item) => item.textContent === label);
  if (!found) throw new Error("Missing panel button " + label);
  return found;
}
async function confirm(label: string) {
  const action = await waitFor(() => button(label));
  await new Promise((done) => setTimeout(done, 550));
  action.click();
}

test("a successful import opens its local copy with the source trail, link and separate actions", async () => {
  await importPage();
  expect(text('[role="tab"][aria-selected="true"]')).toBe("My docs");
  expect(text(".original")).toContain("Copied from");
  expect(text(".original")).toContain(team);
  expect(text(".original")).toContain("Engineering");
  expect(sourceLink()?.href).toContain("/812");
  expect(sourceLink()?.target).toBe("_blank");
  expect(text("header")).not.toContain("Published");
  button("Add to Confluence");
  button("Replace original…");
  await openActions();
  expect(text("dialog")).toContain("Update original");
  expect(text("dialog")).toContain("Replace original…");
  expect(text("dialog")).not.toContain("Replace with a fresh page");
  expect(sent().map(({ route }) => route)).toEqual(["/__mock/confluence/import"]);
});

test("Update original uses the source account and waits for separate content-loss approval", async () => {
  await importPage();
  const source = (await confluence.page("overview.md")).source!;
  calls.length = 0;
  button("Update original").click();
  const update = await waitFor(() => panelButton("Update original"));
  expect(Object.fromEntries(calls.find(({ route }) => route.endsWith("/compare"))!.query)).toEqual({ path: "overview.md", mode: "update", sourceKey: source.key });
  expect(text("dialog .page-comparison")).toContain("Confluence v");
  expect(calls.find(({ route }) => route === "/__mock/confluence")?.query.get("site")).toBe(team);
  expect(document.querySelector(".publish a")?.getAttribute("href")).toBe(source.url);
  expect(document.querySelector(".publish select")).toBeNull();
  expect(sent()).toHaveLength(0);
  refuse = { code: "would-lose-content", error: "The mention would be lost.", approval: "confirm-loss" };
  update.click();
  const consent = await waitFor(() => panelButton("Publish without these parts"));
  expect(text(".publish")).toContain("The mention would be lost");
  expect(sent()).toHaveLength(1);
  consent.click();
  await waitFor(() => expect(text(".publish")).toContain("Page updated"));
  const request = { path: "overview.md", sourceKey: source.key, baseHash: expect.any(String), pictures: {}, comparison: expect.any(String) };
  expect(sent()[0]?.body?.comparison).toBe(sent()[1]?.body?.comparison);
  expect(sent().map(({ route, body }) => [route, body])).toEqual([
    ["/__mock/confluence/original", request],
    ["/__mock/confluence/original", { ...request, overwrite: "confirm-loss" }],
  ]);
  expect(calls.some(({ route }) => route.endsWith("/page"))).toBe(true);
});

test("a missing destination cannot turn an original update into creating another page", async () => {
  await importPage();
  refuse = { code: "needs-space", error: "The original is unavailable." };
  button("Update original").click();
  (await waitFor(() => panelButton("Update original"))).click();
  await waitFor(() => expect(text(".publish")).toContain("The original is unavailable."));
  expect(document.querySelector(".publish select, .publish .picker")).toBeNull();
  expect(text(".publish")).not.toContain("Create page");
  await open("Engineering.md", "Engineering");
  await waitFor(() => expect(document.querySelector(".original, .kit.publish")).toBeNull());
});

async function localCopy(title: string) {
  const copy = title + ".md";
  await open("confluence/Overview/Weekly notes/" + copy, title);
  button("Document menu").click();
  (await waitFor(() => button("Copy to My docs"))).click();
  await waitFor(() => expect(location.hash).toBe(link(copy)));
  await waitFor(() => expect(text('[role="tab"][aria-selected="true"]')).toBe("My docs"));
  return copy;
}

test("a mirror copy opens a review bound to the original and needs consent to replace another author", async () => {
  await transport("/__mock/scene?name=replace-author");
  const copy = await localCopy("Week 52");
  const source = (await confluence.page(copy)).source;
  expect(source?.title).toBe("Week 52");
  await waitFor(() => expect(text(".original")).toContain("Weekly notes"));
  calls.length = 0;
  button("Replace original…").click();
  (await waitFor(() => button("Review replacement"))).click();
  expect(Object.fromEntries(calls.find(({ route }) => route.endsWith("/compare"))!.query)).toEqual({ path: copy, mode: "replace", sourceKey: source!.key });
  const replace = await waitFor(() => button("Replace the page"));
  expect(document.querySelector("dialog a")?.getAttribute("href")).toBe(source!.url);
  const plan = calls.find(({ route }) => route.endsWith("/original/replace"));
  expect(plan?.query.get("sourceKey")).toBe(source!.key);
  expect(plan?.query.get("changeAuthor")).toBe("true");
  expect(replace.disabled).toBe(true);
  expect(sent()).toHaveLength(0);
  document.querySelector<HTMLInputElement>('dialog input[type="checkbox"]')!.click();
  await confirm("Replace the page");
  await waitFor(() => expect(text("dialog")).toContain("The page was replaced"));
  expect(sent()).toMatchObject([{ route: "/__mock/confluence/original/replace", body: { path: copy, changeAuthor: true, sourceKey: source!.key, comparison: expect.any(String) } }]);
  await waitFor(() => expect(sourceLink()?.href).toMatch(/pages\/9\d\d$/));
});

test("the same source key protects resuming and dropping a half-made replacement", async () => {
  await transport("/__mock/scene?name=replace-continues");
  const copy = await localCopy("Week 51");
  const source = (await confluence.page(copy)).source;
  expect(source?.isReplacing).toBe(true);
  calls.length = 0;
  (await waitFor(() => button("Continue replacement…"))).click();
  await waitFor(() => button("Review replacement"));
  (await waitFor(() => button("Drop the half-made page…"))).click();
  await confirm("Drop it");
  await waitFor(() => expect(text("dialog")).toContain("The half-made page is gone"));
  const cancel = calls.filter(({ route }) => route.endsWith("/original/replace/cancel"));
  expect(cancel[0]?.query.get("sourceKey")).toBe(source!.key);
  expect(sent()).toMatchObject([{ route: "/__mock/confluence/original/replace/cancel", body: { path: copy, sourceKey: source!.key, approval: "drop-1" } }]);
  expect(sent()[0]?.body).not.toHaveProperty("comparison");
});

test("an outdated source key requires a fresh review even without a mirror", async () => {
  await importPage();
  scene("none");
  Events.stream.onmessage?.({ data: JSON.stringify({ type: "mirror", path: "" }) });
  await waitFor(() => expect(() => button("Add to Confluence")).toThrow());
  expect(() => button("Publish")).toThrow();
  expect(() => button("Update page")).toThrow();
  calls.length = 0;
  refuse = { code: "source-changed", error: "The source changed." };
  button("Update original").click();
  (await waitFor(() => panelButton("Update original"))).click();
  await waitFor(() => expect(text(".publish")).toMatch(/reopen|open.*again/i));
  expect(document.querySelector(".publish .primary:enabled")).toBeNull();
  expect(sent().map(({ route }) => route)).toEqual(["/__mock/confluence/original"]);
});
