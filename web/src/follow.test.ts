// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { expect, vi } from "vitest";
import { api } from "./api";
import { confluence } from "./confluence";
import { dialog, docOf, editButtons, FLOW, hit, rename } from "./diagram/testEditor";
import { edit, elsewhere, scene } from "./mock";
import type { Scene } from "./mockMirror";
import { button, Events, test, waitFor } from "./testDesk";

const text = (selector: string) => document.querySelector(selector)?.textContent ?? "";
const mirrorEvent = () => Events.stream.onmessage?.({ data: JSON.stringify({ type: "mirror", path: "" }) });
const removed = (path: string) => Events.stream.onmessage?.({ data: JSON.stringify({ type: "removed", path }) });
const top = "confluence/Overview/";
async function arrive(name: Scene) {
  scene(name);
  mirrorEvent();
}
async function open(path: string, title: string) {
  location.hash = "#/" + path.split("/").map(encodeURIComponent).join("/");
  await waitFor(() => expect(text("article h1")).toBe(title));
}
const unread = () => [...document.querySelectorAll('.library a:has([aria-label="Unread"])')].map((item) => item.textContent);
const showConfluence = () => document.querySelector<HTMLElement>("#view-confluence")!.click();

test("a space that was just copied is not marked unread, and what comes later is", async () => {
  await arrive("synced");
  showConfluence();
  await waitFor(() => expect(text(".library")).toContain("Reading list"));
  expect(unread()).toEqual([]);
  await new Promise((resolve) => setTimeout(resolve, 5));
  edit(top + "Reading list.md", "# Reading list\n\nEdited in Confluence.\n");
  mirrorEvent();
  await waitFor(() => expect(unread()).toEqual(["Reading list"]));
});

test("an open page that moves in Confluence stays open", async () => {
  await open(top + "Weekly notes/Week 52.md", "Week 52");
  elsewhere(top + "Weekly notes/Week 52.md", top + "Week 52.md");
  removed(top + "Weekly notes/Week 52.md");
  mirrorEvent();
  await waitFor(() => expect(location.hash).toBe("#/confluence/Overview/Week%2052.md"));
  await waitFor(() => expect(text("article h1")).toBe("Week 52"));
  expect(document.querySelector("main [role=alert]")).toBeNull();
  expect(unread()).not.toContain("Week 52");
});

test("text that is being typed goes along with a page that moves", async () => {
  button("Edit").click();
  await waitFor(() => expect(document.querySelector(".cm-content")).toBeTruthy());
  const { EditorView } = await import("@codemirror/view");
  const editor = EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-content")!)!;
  editor.dispatch({ changes: { from: editor.state.doc.length, insert: "\nTyped meanwhile." } });
  elsewhere(top + "Week 52.md", top + "Projects/Week 52.md");
  removed(top + "Week 52.md");
  mirrorEvent();
  await waitFor(() => expect(location.hash).toBe("#/confluence/Overview/Projects/Week%2052.md"));
  await waitFor(() => expect(text("article")).toContain("Typed meanwhile."));
  await waitFor(() => expect(text(".save")).toBe("Saved"));
});

test("an open page that is deleted in Confluence says so and where its doc is", async () => {
  await open(top + "Reading list.md", "Reading list");
  elsewhere(top + "Reading list.md", null);
  removed(top + "Reading list.md");
  mirrorEvent();
  await waitFor(() => expect(text("main [role=alert]")).toContain("not in Confluence any more"));
  expect(text("main [role=alert]")).toContain("confluence/.galley/trash");
  expect(text("main")).not.toContain("File not found");
  await open(top + "Weekly notes.md", "Weekly notes");
  await waitFor(() => expect(document.querySelector("main [role=alert]")).toBeNull());
});

test("a page that moves while its diagram is being changed waits for the reader, then stays open", async () => {
  const [from, to] = [top + "Weekly notes/Week 51.md", top + "Week 51.md"];
  edit(from, docOf(FLOW));
  mirrorEvent();
  await open(from, "Webhook delivery");
  await waitFor(() => expect(editButtons()).toHaveLength(1));
  editButtons()[0]!.click();
  await waitFor(() => expect(dialog()).toBeTruthy());
  await rename("A", "Mine");
  elsewhere(from, to);
  removed(from);
  mirrorEvent();
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(hit("A").getAttribute("aria-label")).toBe("Mine, box");
  expect(location.hash).toBe("#/confluence/Overview/Weekly%20notes/Week%2051.md");
  button("Cancel").click();
  await waitFor(() => expect(location.hash).toBe("#/confluence/Overview/Week%2051.md"));
  await waitFor(() => expect(text("article h1")).toBe("Webhook delivery"));
  expect(document.querySelector("main [role=alert]")).toBeNull();
});

test("a diagram that was changed while its page moved is saved where the page is now", async () => {
  const [from, to] = [top + "Week 51.md", top + "Projects/Week 51.md"];
  await open(from, "Webhook delivery");
  await waitFor(() => expect(editButtons()).toHaveLength(1));
  editButtons()[0]!.click();
  await waitFor(() => expect(dialog()).toBeTruthy());
  await rename("A", "Mine");
  elsewhere(from, to);
  removed(from);
  mirrorEvent();
  await new Promise((resolve) => setTimeout(resolve, 200));
  button("Done").click();
  await waitFor(() => expect(dialog()).toBeNull());
  expect((await api.doc(to)).markdown).toContain("Mine");
  await waitFor(() => expect(location.hash).toBe("#/confluence/Overview/Projects/Week%2051.md"));
  await waitFor(() => expect(text("article h1")).toBe("Webhook delivery"));
  expect(document.querySelector("main [role=alert]")).toBeNull();
  await waitFor(() => expect(unread()).not.toContain("Webhook delivery"));
});

test("a page deleted while its diagram is being changed is explained once", async () => {
  const path = top + "Projects/Week 51.md";
  await waitFor(() => expect(editButtons()).toHaveLength(1));
  editButtons()[0]!.click();
  await waitFor(() => expect(dialog()).toBeTruthy());
  await rename("A", "Mine again");
  elsewhere(path, null);
  removed(path);
  mirrorEvent();
  await new Promise((resolve) => setTimeout(resolve, 200));
  button("Done").click();
  await waitFor(() => expect(dialog()!.textContent).toContain("Not saved."));
  button("Cancel").click();
  await waitFor(() => expect(text("main > [role=alert]")).toContain("not in Confluence any more"));
  expect(document.querySelectorAll("main > [role=alert]")).toHaveLength(1);
});

test("a doc can be added under a folder of Confluence", async () => {
  await open("Plans/search.md", "Search rollout");
  await waitFor(() => button("Add to Confluence"));
  button("Add to Confluence").click();
  const parent = await waitFor(() => {
    const input = document.querySelector<HTMLInputElement>('dialog input[role="combobox"]');
    if (!input) throw new Error("No parent field");
    return input;
  });
  parent.focus();
  await waitFor(() => expect(text('dialog [role="listbox"]')).toContain("Projects 2026Folder · Overview"));
  button("Cancel").click();
});

test("a copy says how many parts stayed behind", async () => {
  edit(top + "Weekly notes.md", "# Weekly notes\n\n{kept:jira macro}\n");
  await open(top + "Weekly notes.md", "Weekly notes");
  button("Document menu").click();
  (await waitFor(() => button("Copy to My docs"))).click();
  await waitFor(() => expect(text(".toast")).toBe("Copied to My docs. 1 part is only on the Confluence page."));
});

test("an import stays open while its docs arrive, so its result can be read", async () => {
  await open("Plans/search.md", "Search rollout");
  button("Import from Confluence").click();
  await waitFor(() => expect(text("dialog")).toContain("Import from Confluence"));
  await open("Plans/migration.md", "Database migration");
  expect(text("dialog")).toContain("Import from Confluence");
  button("Cancel").click();
});

test("a refused token offers to connect again, with the form", async () => {
  await arrive("refused");
  showConfluence();
  await waitFor(() => expect(text(".space [role=alert]")).toContain("did not accept"));
  button("Connect").click();
  await waitFor(() => expect(document.querySelector('dialog input[name="token"]')).toBeTruthy());
  button("Close").click();
});

test("a copy whose folder is gone can be made again", async () => {
  await arrive("missing");
  await waitFor(() => button("Copy it again"));
  // Trying to sync answers without a code, and must not take the way out away.
  await confluence.connect("example.atlassian.net", "reader@example.test", "mock-only-value");
  button("Sync now").click();
  await new Promise((resolve) => setTimeout(resolve, 300));
  await waitFor(() => button("Copy it again"));
});

test("a doc is not said to be in the trash when the whole folder was removed by hand", async () => {
  await arrive("synced");
  await open(top + "Reading list.md", "Reading list");
  arrive("missing");
  elsewhere(top + "Reading list.md", null);
  removed(top + "Reading list.md");
  mirrorEvent();
  await waitFor(() => expect(text("main [role=alert]")).toContain("not found"));
  expect(text("main")).not.toContain(".galley/trash");
});

test("damaged settings say what is wrong, and the docs stay readable", async () => {
  await arrive("damaged");
  await waitFor(() => expect(text(".space [role=alert]")).toContain("cannot read mirrors.json"));
  expect(text(".library")).toContain("Reading list");
  expect(text("main")).not.toContain("Can’t reach your docs");
  expect(document.querySelector('.space a[href=""]')).toBeNull();
});

test("a page that both sides moved is settled in the plan, because Update page only sends text", async () => {
  await arrive("moved");
  await waitFor(() => expect(text(".conflicts")).toContain("moved both here"));
  expect(text(".conflicts")).not.toContain("Update page");
  button("Keep Week 52 where it is here").click();
  await waitFor(() => expect(text("dialog")).toContain("Push to Confluence"));
  button("Cancel").click();
});

test("many docs arriving at once do not make the app ask for everything again for each of them", async () => {
  const asked = vi.spyOn(api, "tree");
  for (let count = 0; count < 60; count += 1) Events.stream.onmessage?.({ data: JSON.stringify({ type: "added", path: `new/${count}.md` }) });
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(asked.mock.calls.length).toBeLessThan(5);
  asked.mockClear();
  edit(top + "Reading list.md", "# Reading list, renamed\n");
  mirrorEvent();
  await waitFor(() => expect(asked).toHaveBeenCalled());
  asked.mockRestore();
});
