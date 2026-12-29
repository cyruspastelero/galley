// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { expect, vi } from "vitest";
import { test, waitFor, path, clipboard, Events, button, key, fill } from "./testDesk";
import { diagram } from "./images";
import { api } from "./api";

test("library opens the first document with a heading index and a hash link", () => {
  expect(location.hash).toBe("#/" + path);
  expect(document.querySelectorAll(".outline button")).toHaveLength(4);
  expect(document.querySelector(".library [aria-current]")?.textContent).toBe("Webhook delivery");
  expect(document.querySelector(".marked")).toBeNull();
});

test("document paths and code stay intact during browser translation", () => {
  expect(document.querySelector(".crumb")?.getAttribute("translate")).toBe("no");
  expect(document.querySelector("article code")?.getAttribute("translate")).toBe("no");
});

test("the reader marks an external insertion, steps to it and remembers acknowledgement", async () => {
  const doc = await api.doc(path);
  await api.save(path, doc.markdown + "\n\nAdded by the agent.", doc.hash);
  Events.stream.change();
  await waitFor(() => expect(document.querySelectorAll(".marked")).toHaveLength(1));
  key("n");
  await waitFor(() =>
    expect(document.querySelector("[data-current]")?.textContent).toContain("Added by the agent."),
  );
  button("Mark as read").click();
  Events.stream.change();
  await waitFor(() => expect(document.querySelector(".marked")).toBeNull());
});

test("a rich copy offers both promised MIME types and the diagram marker", async () => {
  button("Copy for Confluence").click();
  await waitFor(() => expect(document.querySelector(".kit")?.textContent).toContain("[Diagram 1]"));
  const slots = clipboard.at(-1)!;
  expect((await slots["text/html"])?.type).toBe("text/html");
  expect((await slots["text/plain"])?.type).toBe("text/plain");
  button("Close paste kit").click();
});

test("a gutter opens the Markdown source and Cmd+E returns to reading", async () => {
  button("Edit line 1").click();
  await waitFor(() =>
    expect(document.querySelector(".cm-content")?.textContent).toContain("# Webhook delivery"),
  );
  key("e", true);
  await waitFor(() => expect(document.querySelector(".cm-content")).toBeNull());
});

const svgOf = async (code: string) => decodeURIComponent((await diagram(code, "plan.md")).split(",")[1]!);

test("diagrams are drawn by hand and carry their own size and lettering", async () => {
  const svg = await svgOf("flowchart LR\nA-->B");
  expect(svg).toMatch(/^<svg(?=[^>]* width="[\d.]+")(?=[^>]* height="[\d.]+")/);
  expect(svg).toContain("Patrick Hand");
  expect(svg).toContain("data:font/woff2;base64,");
});

test("a diagram that asks for the classic look is set in the app's own font", async () => {
  const svg = await svgOf("---\nconfig:\n  look: classic\n---\nflowchart LR\nA-->B");
  expect(svg).toMatch(/^<svg(?=[^>]* width="[\d.]+")(?=[^>]* height="[\d.]+")/);
  expect(svg).toContain("Geist Variable, system-ui, sans-serif");
  expect(svg).toContain("data:font/woff2;base64,");
  expect(svg).not.toContain("Patrick Hand");
});

test("the visible block stays at its offset when a paragraph is inserted above it", async () => {
  const reader = document.querySelector<HTMLElement>(".reader")!;
  reader.scrollTop = 100;
  const visible = document.querySelector("article h2")!.closest("section")!;
  const before = document.querySelectorAll(".block").length;
  const geometry = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
    this: Element,
  ) {
    const inserted = document.querySelectorAll(".block").length > before;
    if (this === visible) return new DOMRect(0, inserted ? 48 : 8, 500, 64);
    return new DOMRect();
  });
  try {
    const doc = await api.doc(path);
    await api.save(path, "New opening.\n\n" + doc.markdown, doc.hash);
    Events.stream.change();
    await waitFor(() => expect(reader.scrollTop).toBe(140));
  } finally {
    geometry.mockRestore();
  }
});

async function conflictingEdit() {
  button("Edit").click();
  await waitFor(() => expect(document.querySelector(".cm-content")).toBeTruthy());
  const { EditorView } = await import("@codemirror/view");
  const editor = EditorView.findFromDOM(document.querySelector(".cm-content")!)!;
  const doc = await api.doc(path);
  editor.dispatch({ changes: { from: 0, insert: "My version.\n\n" } });
  await api.save(path, "File version.\n\n" + doc.markdown, doc.hash);
  await waitFor(() => expect(button("Keep mine")).toBeTruthy());
  expect(editor.state.doc.toString()).toMatch(/^My version/);
  return editor;
}

test("keep mine submits the latest keystrokes against the conflict hash", async () => {
  const editor = await conflictingEdit();
  editor.dispatch({ changes: { from: 0, insert: "Latest. " } });
  button("Keep mine").click();
  await waitFor(async () => expect((await api.doc(path)).markdown).toMatch(/^Latest. My version/));
  await waitFor(() => expect(document.querySelector(".save")?.textContent).toBe("Saved"));
  button("Read").click();
  await waitFor(() => expect(document.querySelector(".cm-content")).toBeNull());
});

test("use the file's replaces the editor without overwriting the file", async () => {
  const editor = await conflictingEdit();
  button("Use the file’s").click();
  await waitFor(() => expect(editor.state.doc.toString()).toMatch(/^File version/));
  expect((await api.doc(path)).markdown).toBe(editor.state.doc.toString());
});

test("search distinguishes no results from a matching title", async () => {
  const search = document.querySelector<HTMLInputElement>(".library input")!;
  fill(search, "missing-article");
  await waitFor(() => expect(document.querySelector(".library nav")?.textContent).toContain("No results"));
  fill(search, "conventions");
  await waitFor(() => expect(document.querySelector(".result")?.textContent).toContain("API conventions"));
  fill(search, "");
});

test("a second file event cannot hide a change to the current file", async () => {
  const doc = await api.doc(path);
  await api.save(path, doc.markdown + "\n\nSimultaneous changes.", doc.hash);
  Events.stream.change();
  Events.stream.onmessage?.({ data: JSON.stringify({ path: "README.md", type: "changed" }) });
  await waitFor(() =>
    expect(document.querySelector("article")?.textContent).toContain("Simultaneous changes."),
  );
});

test("a runbook can be created in a folder, moved and sent to the named trash folder", async () => {
  button("New document").click();
  await waitFor(() => expect(document.querySelector("dialog[open]")).toBeTruthy());
  function input(name: string) {
    return document.querySelector<HTMLInputElement>('dialog [name="' + name + '"]')!;
  }
  fill(input("name"), "Restore");
  fill(input("folder"), "Runbooks");
  const template = document.querySelector<HTMLSelectElement>("dialog select")!;
  template.value = "runbook";
  template.dispatchEvent(new Event("change", { bubbles: true }));
  button("Create document").click();
  await waitFor(() => expect(document.querySelector("article h1")?.textContent).toBe("Restore"));
  expect(location.hash).toBe("#/Runbooks/Restore.md");
  expect(document.querySelector("article h2")?.textContent).toBe("Symptoms");
  button("Document menu").click();
  await waitFor(() => button("Rename or move")).then((el) => el.click());
  await waitFor(() => expect(input("name")).toBeTruthy());
  fill(input("folder"), "Ops");
  button("Rename or move").click();
  await waitFor(() => expect(location.hash).toBe("#/Ops/Restore.md"));
  await waitFor(() => button("Document menu")).then((el) => el.click());
  await waitFor(() => button("Move to trash")).then((el) => el.click());
  await waitFor(() => expect(document.querySelector("dialog")?.textContent).toContain(".galley/trash"));
  button("Move to trash").click();
  await waitFor(() => expect(location.hash).toBe("#/" + path));
});

test("saving a local edit keeps pending agent marks without marking the new typing", async () => {
  await waitFor(() => expect(document.querySelector("article h1")?.textContent).toBe("Webhook delivery"));
  if (document.querySelector(".marked")) button("Mark as read").click();
  await waitFor(() => expect(document.querySelector(".marked")).toBeNull());
  const doc = await api.doc(path);
  await api.save(path, doc.markdown + "\n\nNew from agent.", doc.hash);
  Events.stream.change();
  await waitFor(() =>
    expect(document.querySelector(".marked")?.parentElement?.textContent).toContain("New from agent."),
  );
  button("Edit").click();
  await waitFor(() => expect(document.querySelector(".cm-content")).toBeTruthy());
  const { EditorView } = await import("@codemirror/view");
  const editor = EditorView.findFromDOM(document.querySelector(".cm-content")!)!;
  editor.dispatch({ changes: { from: 0, insert: "Local change.\n\n" } });
  await waitFor(() => expect(document.querySelector("article")?.textContent).toContain("Local change."));
  expect(document.querySelectorAll(".marked")).toHaveLength(1);
  expect(document.querySelector(".marked")?.parentElement?.textContent).toContain("New from agent.");
});

test("folder pages have a separate chevron and one title link", async () => {
  const page = document.querySelector<HTMLAnchorElement>('.library a[href="#/Engineering.md"]');
  expect(page?.textContent).toBe("Engineering");
  button("Collapse Engineering").click();
  await waitFor(() =>
    expect(document.querySelector('.library a[href="#/Engineering/webhooks.md"]')).toBeNull(),
  );
  button("Expand Engineering").click();
  await waitFor(() =>
    expect(document.querySelector('.library a[href="#/Engineering/webhooks.md"]')).toBeTruthy(),
  );
  expect(document.querySelectorAll('.library a[href="#/Runbooks/index.md"]')).toHaveLength(1);
});

test("the outline follows the heading in the upper third of the viewport", async () => {
  const reader = document.querySelector<HTMLElement>(".reader")!;
  const headings = [...reader.querySelectorAll("article h2")];
  const bounds = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
    this: Element,
  ) {
    if (this === reader) return new DOMRect(0, 60, 900, 840);
    return new DOMRect(0, 300 + (headings.indexOf(this) - 1) * 420, 600, 30);
  });
  try {
    reader.dispatchEvent(new Event("scroll"));
    await waitFor(() =>
      expect(document.querySelector(".outline [aria-current]")?.textContent).toBe(headings[1]?.textContent),
    );
  } finally {
    bounds.mockRestore();
  }
});
