// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { afterEach, expect, vi } from "vitest";
import { buildDoc } from "../../src/core/document";
import { edit } from "./mock";
import { sessionFor } from "./proof";
import { button, Events, path, test, transport, waitFor } from "./testDesk";
import { compare } from "./versions";

const box = () => document.querySelector("dialog.history");
const options = () => [...document.querySelectorAll<HTMLElement>("dialog.history [role=option]")];
const rows = (selector: string) => [...document.querySelectorAll("dialog.history " + selector)].map((one) => one.textContent);
const file = async () => (await (await transport("/__mock/doc?path=" + encodeURIComponent(path))).json()) as { markdown: string };
const session = () => sessionFor("/workspace/handbook", path);

/** Somebody writes to the file, and the app hears of it. */
async function write(change: (text: string) => string) {
  const markdown = change((await file()).markdown);
  edit(path, markdown);
  Events.stream.change();
  await waitFor(() => expect(session().snapshot().doc?.markdown).toBe(markdown));
}
async function open() {
  button("Document menu").click();
  (await waitFor(() => button("History"))).click();
  await waitFor(() => expect(rows(".block").length).toBeGreaterThan(0));
}
afterEach(async () => {
  if (box()) button("Close").click();
  await waitFor(() => expect(box()).toBeNull());
  vi.stubGlobal("fetch", transport);
});

test("shows when a doc changed and marks what is new and what is gone", async () => {
  await write((text) => text.replace("## Launch checklist", "## Before launch"));
  await open();
  expect(options().map((one) => one.getAttribute("aria-selected"))).toEqual(["true", "false"]);
  expect(options()[0]!.textContent).toContain("Changed on disk");
  expect(rows(".block:has(.marked) h2")).toEqual(["Before launch"]);
  expect(rows(".removed h2")).toEqual(["Launch checklist"]);
  expect(box()!.textContent).toContain("1 changed or new, 1 taken out");
  expect(() => button("Restore this version")).toThrow();
});

test("the arrow keys go through the versions, and one of them comes back", async () => {
  await open();
  options()[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
  await waitFor(() => expect(options()[1]!.getAttribute("aria-selected")).toBe("true"));
  expect(document.activeElement).toBe(options()[1]);
  (await waitFor(() => button("Restore this version"))).click();
  await waitFor(() => expect(box()).toBeNull());
  expect((await file()).markdown).toContain("## Launch checklist");
  await waitFor(() => expect(document.querySelector(".toast")?.textContent).toContain("Restored"));
  await open();
  expect(options()).toHaveLength(3);
  expect(options()[0]!.textContent).toContain("Restored");
});

test("saves what was typed before it restores, so that is kept too", async () => {
  const typed = (await file()).markdown + "\n\nTyped a moment ago";
  await open();
  options().at(-1)!.click();
  await waitFor(() => expect(options().at(-1)!.getAttribute("aria-selected")).toBe("true"));
  session().type(typed);
  const sent: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method) sent.push(url.replace("/__mock/", ""));
    return transport(url, init);
  });
  (await waitFor(() => button("Restore this version"))).click();
  await waitFor(() => expect(box()).toBeNull());
  expect(sent).toEqual(["doc", "history/restore"]);
  expect((await file()).markdown).not.toContain("Typed a moment ago");
  await open();
  expect(options()[1]!.textContent).toContain("Edited in Galley");
});

test("restores nothing when the file changed at that moment", async () => {
  await open();
  options()[1]!.click();
  await waitFor(() => button("Restore this version"));
  edit(path, "# Webhook delivery\n\nAn agent was faster");
  button("Restore this version").click();
  await waitFor(() => expect(box()?.querySelector("[role=alert]")?.textContent).toContain("nothing was restored"));
  expect((await file()).markdown).toContain("An agent was faster");
});

test("restores nothing while a conflict waits for an answer", async () => {
  session().type("# Webhook delivery\n\nmine");
  edit(path, "# Webhook delivery\n\ntheirs");
  await session().save();
  expect(session().snapshot().conflict).toBeTruthy();
  await expect(session().restore("any")).rejects.toThrow("conflict first");
  expect((await file()).markdown).toContain("theirs");
  session().resolve(false);
});

test("says once that old versions cannot be kept", async () => {
  const tell = () => Events.stream.onmessage?.({ data: JSON.stringify({ type: "history", path: "", message: "Old versions cannot be kept." }) });
  tell();
  await waitFor(() => expect(document.body.textContent).toContain("Old versions cannot be kept."));
  button("Dismiss").click();
  await waitFor(() => expect(document.body.textContent).not.toContain("Old versions cannot be kept."));
  tell();
  await new Promise((done) => setTimeout(done, 50));
  expect(document.body.textContent).not.toContain("Old versions cannot be kept.");
});

test("an edited block shows its old text right above the new one", () => {
  const blocks = (keys: string) => [...keys].map((key) => ({ key, html: key, line: 1 }));
  const told = (before: string, now: string) => compare(blocks(before), blocks(now)).map(({ block, kind }) => ({ same: "", new: "+", removed: "-" })[kind] + block.key).join(" ");
  expect(told("abc", "axc")).toBe("a -b +x c");
  expect(told("abc", "bc")).toBe("-a b c");
  expect(told("aab", "ab")).toBe("a -a b");
  expect(told("abcde", "acdbe")).toBe("a -b c d +b e");
  expect(told("abc", "")).toBe("-a -b -c");
  expect(compare(null, blocks("ab")).map(({ kind }) => kind)).toEqual(["same", "same"]);
});

test("marks both ends of a changed reference without marking unrelated text or unused definitions", () => {
  const doc = (url: string, unused: string) => buildDoc("plan.md", `Keep.\n\n[Docs][d]\n\n[d]: ${url}\n[u]: ${unused}`, "").blocks;
  const old = doc("https://example.org/old", "old.md");
  const current = doc("https://example.org/new", "new.md");
  expect(compare(old, current).map(({ kind }) => kind)).toEqual(["same", "removed", "new"]);
  expect(compare(old, doc("https://example.org/old", "new.md")).every(({ kind }) => kind === "same")).toBe(true);
});

test("shows the previous and current destinations when a reference changes", async () => {
  await write(() => "# Review\n\n[Docs][d]\n\n[d]: https://example.org/old");
  await write((text) => text.replace("/old", "/new"));
  await open();
  expect(rows(".removed")).toHaveLength(1);
  expect(rows(".removed")[0]).toContain("https://example.org/old");
  expect(rows(".block:has(.marked)")[0]).toContain("https://example.org/new");
});
