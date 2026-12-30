// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { expect, vi } from "vitest";
import { confluence } from "./confluence";
import { Proof } from "./proof";
import { button, fill, openActions, test, transport, waitFor } from "./testDesk";

async function openExistingPage() {
  vi.stubGlobal("fetch", transport);
  await confluence.connect("example.atlassian.net", "reader@example.test", "mock-only-value");
  location.hash = "#/Engineering.md";
  await waitFor(() => expect(document.querySelector("article h1")?.textContent).toBe("Engineering"));
  await waitFor(() => button("Update page"));
}

function panelButton(label: string) {
  const target = Array.from(document.querySelectorAll<HTMLButtonElement>(".publish button, dialog button")).find(
    (element) => element.textContent === label,
  );
  if (!target) throw new Error("Missing publish control " + label);
  return target;
}

function field(name: string) {
  const input = document.querySelector<HTMLInputElement>('.publish input[name="' + name + '"]');
  if (!input) throw new Error("Missing input " + name);
  return input;
}

test("connecting clears the password immediately and keeps the other fields on error", async () => {
  await openActions();
  const command = await waitFor(() => button("Publish to Confluence"));
  command.click();
  const token = await waitFor(() => field("token"));
  expect(token.type).toBe("password");
  expect(token.autocomplete).toBe("off");
  fill(field("site"), "example.atlassian.net");
  fill(field("email"), "reader@example.test");
  fill(token, "invalid");
  panelButton("Connect").click();
  expect(token.value).toBe("");
  await waitFor(() => expect(document.querySelector(".publish [role=alert]")).toBeTruthy());
  expect(field("email").value).toBe("reader@example.test");
  expect(field("site").value).toBe("example.atlassian.net");
  fill(field("token"), "mock-only-value");
  panelButton("Connect").click();
  await waitFor(() => panelButton("Create page"));
  button("Close publish panel").click();
  expect(JSON.stringify([localStorage, sessionStorage])).not.toContain("mock-only-value");
});

test("publishing uses the suggested parent and reports an undrawable diagram", async () => {
  await confluence.connect("example.atlassian.net", "reader@example.test", "mock-only-value");
  button("Publish").click();
  await waitFor(() => expect(field("parent").value).toBe("Engineering"));
  field("parent").focus();
  fill(field("parent"), "home");
  const home = await waitFor(() => button("Space home page"));
  home.click();
  await waitFor(() => expect(field("parent").value).toBe("Space home page"));
  let sentParent: unknown;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/publish")) sentParent = JSON.parse(String(init?.body)).parentId;
    return transport(url, init);
  });
  await waitFor(() => expect(panelButton("Create page").disabled).toBe(false));
  panelButton("Create page").click();
  await waitFor(() => expect(document.querySelector(".publish")?.textContent).toContain("Page created"));
  expect(document.querySelector(".publish")?.textContent).toContain("[Diagram 1]");
  expect(sentParent).toBe("");
  expect(JSON.stringify(localStorage)).toContain("galley-space");
  await waitFor(() => expect(document.querySelector("header")?.textContent).toContain("Published"));
  expect(document.querySelector("header a")?.getAttribute("href")).toContain("atlassian.net");
  button("Update page").click();
  await waitFor(() => panelButton("Update page"));
  button("Close publish panel").click();
});

test("an edited page requires a second explicit click before overwrite", async () => {
  await openExistingPage();
  const attempts: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/publish")) {
      const data = JSON.parse(String(init?.body));
      attempts.push(data.overwrite);
    }
    return transport(url, init);
  });
  button("Update page").click();
  const update = await waitFor(() => panelButton("Update page"));
  update.click();
  const replace = await waitFor(() => panelButton("Update with this version"));
  expect(attempts).toEqual([undefined]);
  expect(document.querySelector(".publish a")?.textContent).toContain("Open the page");
  replace.click();
  await waitFor(() => expect(document.querySelector(".publish")?.textContent).toContain("Page updated"));
  expect(attempts).toEqual([undefined, "100@2"]);
  button("Close publish panel").click();
});

test("a linked page that was deleted offers a new page instead of a dead end", async () => {
  await openExistingPage();
  const sent: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.includes("/confluence/compare")) return Response.json({ code: "page-gone", error: "Confluence cannot find this page any more." }, { status: 409 });
    if (url.endsWith("/publish")) sent.push(JSON.parse(String(init?.body)));
    return transport(url, init);
  });
  button("Update page").click();
  const again = await waitFor(() => panelButton("Create a new page"));
  expect(document.querySelector("dialog")?.textContent).toContain("cannot find this page");
  again.click();
  await waitFor(() => expect(panelButton("Create page").disabled).toBe(false));
  expect(document.querySelector("dialog")).toBeNull();
  expect(sent).toEqual([]);
  panelButton("Create page").click();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toHaveProperty("spaceId");
  button("Close publish panel").click();
});

test("a page that already exists is updated only after a second click, in the space that was chosen", async () => {
  await openExistingPage();
  const sent: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (!url.endsWith("/publish")) return transport(url, init);
    const data = JSON.parse(String(init?.body));
    sent.push(data);
    if (data.overwrite) return transport(url, init);
    const body = { code: "page-exists", url: "https://example.atlassian.net/wiki/pages/9", error: "Already there.", approval: "9@3" };
    return Response.json(body, { status: 409 });
  });
  location.hash = "#/README.md";
  await waitFor(() => button("Publish"));
  button("Publish").click();
  await waitFor(() => panelButton("Create page"));
  await waitFor(() => expect(panelButton("Create page").disabled).toBe(false));
  panelButton("Create page").click();
  await waitFor(() => panelButton("Update with this version"));
  panelButton("Go back").click();
  await waitFor(() => expect(document.querySelector(".publish [role=alert]")).toBeNull());
  panelButton("Create page").click();
  (await waitFor(() => panelButton("Update with this version"))).click();
  await waitFor(() => expect(document.querySelector(".publish [role=status]")?.textContent).toMatch(/Page (created|updated)/));
  expect(sent.map((data) => data.overwrite)).toEqual([undefined, undefined, "9@3"]);
  expect(sent[2]?.spaceId).toBe(sent[0]?.spaceId);
  button("Close publish panel").click();
});

test("a new page that would show only the name of a part asks first, without a link to a page", async () => {
  await openExistingPage();
  const sent: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (!url.endsWith("/publish")) return transport(url, init);
    sent.push(JSON.parse(String(init?.body)).overwrite);
    if (sent.length > 1) return transport(url, init);
    return Response.json({ code: "would-lose-content", url: "", error: '"jira macro" cannot be put here.', approval: "new-ab" }, { status: 409 });
  });
  button("Update page").click();
  (await waitFor(() => panelButton("Update page"))).click();
  const agree = await waitFor(() => panelButton("Publish without these parts"));
  expect(document.querySelector(".publish [role=alert]")?.textContent).toContain("jira macro");
  expect([...document.querySelectorAll(".publish a")].map((link) => link.textContent).join()).not.toContain("Open the page");
  agree.click();
  await waitFor(() => expect(sent).toEqual([undefined, "new-ab"]));
  button("Close publish panel").click();
});

test("an edit that would lose part of the page names it, and going back is the easy choice", async () => {
  await openExistingPage();
  const sent: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (!url.endsWith("/publish")) return transport(url, init);
    sent.push(JSON.parse(String(init?.body)).overwrite);
    if (sent.length > 2) return transport(url, init);
    const error = '"Careful now" was changed. It would lose: text colours.';
    return Response.json({ code: "would-lose-content", url: "https://example.atlassian.net/wiki/pages/9", error, approval: "9@3-ab" }, { status: 409 });
  });
  button("Update page").click();
  (await waitFor(() => panelButton("Update page"))).click();
  const back = await waitFor(() => panelButton("Go back"));
  expect(document.querySelector(".publish [role=alert]")?.textContent).toContain("Careful now");
  expect(back.className).toBe("primary");
  expect(document.activeElement).toBe(back);
  expect(panelButton("Publish without these parts").className).not.toContain("primary");
  back.click();
  (await waitFor(() => panelButton("Review changes"))).click();
  (await waitFor(() => panelButton("Update page"))).click();
  (await waitFor(() => panelButton("Publish without these parts"))).click();
  await waitFor(() => expect(sent).toEqual([undefined, undefined, "9@3-ab"]));
  button("Close publish panel").click();
});

test("the publishing save waits for an outstanding write and later keystrokes", async () => {
  const proof = new Proof("README.md", "test-pending");
  await proof.refresh();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const writes: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "PUT") {
      writes.push(JSON.parse(String(init.body)).markdown);
      await pending;
    }
    return transport(url, init);
  });
  proof.type("First edit");
  const saving = proof.save();
  const publishing = proof.savedDocument();
  proof.type("Final edit");
  release();
  await saving;
  expect((await publishing).markdown).toBe("Final edit");
  expect(writes).toEqual(["First edit", "Final edit"]);
});

test("a failed save prevents publishing and leaves the draft in the editor", async () => {
  await openExistingPage();
  let published = false;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "PUT") return Response.json({ error: "Disk full" }, { status: 500 });
    if (url.endsWith("/publish")) published = true;
    return transport(url, init);
  });
  button("Edit").click();
  const content = await waitFor(() => {
    const node = document.querySelector<HTMLElement>(".cm-content");
    if (!node) throw new Error("Editor not ready");
    return node;
  });
  const { EditorView } = await import("@codemirror/view");
  const editor = EditorView.findFromDOM(content)!;
  editor.dispatch({ changes: { from: 0, insert: "Unsaved text" } });
  button("Update page").click();
  await waitFor(() => expect(document.querySelector("dialog [role=alert]")?.textContent).toMatch(/save/i));
  expect(published).toBe(false);
  expect(editor.state.doc.toString()).toMatch(/^Unsaved text/);
});
