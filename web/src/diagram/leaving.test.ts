// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { afterEach, expect, vi } from "vitest";
import { api } from "../api";
import { link } from "../model";
import { Proof, draftGoesAlong } from "../proof";
import { button, path, test, waitFor } from "../testDesk";
import { targetIn } from "./fence";
import { saveDiagram } from "./save";
import { FLOW, dialog, docOf, hit, isClosed, onDisk, open, rename, write } from "./testEditor";

const OTHER = "Team handbook.md";
const other = async () => (await api.tree()).docs.map((doc) => doc.path).find((one) => one !== path) ?? OTHER;
const home = link(path);
const shown = () => document.querySelector(".crumb")!.textContent;
const pause = () => new Promise((done) => setTimeout(done, 100));

afterEach(async () => {
  if (dialog()) button("Cancel").click();
  await isClosed();
  location.hash = home;
  await waitFor(() => expect(shown()).toContain("webhooks.md"));
});

test("another address asks first, and staying keeps the editor and its changes", async () => {
  await open(docOf(FLOW));
  await rename("A", "Mine");
  location.hash = link(await other());
  await waitFor(() => button("Discard"));
  expect(location.hash).toBe(home);
  expect(shown()).toContain("webhooks.md");
  button("Keep editing").click();
  await waitFor(() => button("Done"));
  expect(hit("A").getAttribute("aria-label")).toBe("Mine, box");
  button("Done").click();
  await isClosed();
  await pause();
  expect(await onDisk()).toContain("Mine");
  expect(location.hash).toBe(home);
});

test("discarding goes to the address that was asked for", async () => {
  await open(docOf(FLOW));
  await rename("A", "Mine");
  const next = link(await other());
  location.hash = next;
  await waitFor(() => button("Discard"));
  button("Discard").click();
  await isClosed();
  await waitFor(() => expect(location.hash).toBe(next));
  await waitFor(() => expect(shown()).not.toContain("webhooks.md"));
  expect(await onDisk()).toBe(docOf(FLOW));
});

test("an editor without changes does not hold the reader back", async () => {
  await open(docOf(FLOW));
  location.hash = link(await other());
  await isClosed();
  await waitFor(() => expect(shown()).not.toContain("webhooks.md"));
});

test("typing in the doc's own editor is saved when the address changes at once", async () => {
  await write(docOf(FLOW));
  await waitFor(() => expect(document.querySelector("article")!.textContent).toContain("The end."));
  button("Edit").click();
  const content = await waitFor(() => document.querySelector<HTMLElement>(".cm-content") ?? expect.fail("No editor"));
  const { EditorView } = await import("@codemirror/view");
  EditorView.findFromDOM(content)!.dispatch({ changes: { from: 0, insert: "Just typed. " } });
  location.hash = link(await other());
  await waitFor(() => expect(shown()).not.toContain("webhooks.md"));
  await vi.waitFor(async () => expect(await onDisk()).toMatch(/^Just typed\. /), { timeout: 4000 });
});

test("when the doc was moved or deleted, Done keeps the editor open and offers the text", async () => {
  await open(docOf(FLOW));
  await rename("A", "Mine");
  await api.rename(path, "Engineering/moved.md");
  button("Done").click();
  await waitFor(() => expect(dialog()!.textContent).toContain("Not saved."));
  expect(button("Copy text")).toBeTruthy();
  expect(hit("A").getAttribute("aria-label")).toBe("Mine, box");
  expect((await api.doc("Engineering/moved.md")).markdown).toBe(docOf(FLOW));
  await api.rename("Engineering/moved.md", path);
  button("Done").click();
  await isClosed();
  expect(await onDisk()).toContain("Mine");
});

test("a diagram that could not be written stays in the editor, and earlier typing stays in the draft", async () => {
  await write(docOf(FLOW));
  const proof = new Proof(path, "a test of its own");
  await proof.refresh();
  const save = vi.spyOn(api, "save").mockRejectedValue(new Error("Disk is full."));
  const code = FLOW.replace("Start", "Mine");
  try {
    expect(await saveDiagram(proof, targetIn(docOf(FLOW), FLOW, 0), code)).toEqual({ state: "failed", reason: "Disk is full." });
    expect(proof.snapshot().draft).toBeUndefined();
    proof.type("Typed. " + docOf(FLOW));
    expect(await saveDiagram(proof, targetIn(docOf(FLOW), FLOW, 0), code)).toMatchObject({ state: "failed" });
    expect(proof.snapshot().draft?.text).toBe("Typed. " + docOf(FLOW));
  } finally {
    save.mockRestore();
  }
  expect(await saveDiagram(proof, targetIn(docOf(FLOW), FLOW, 0), code)).toEqual({ state: "saved" });
  expect(await onDisk()).toBe("Typed. " + docOf(code));
});

test("unsaved typing goes along when the doc moves", async () => {
  await write(docOf(FLOW));
  const [from, to] = [new Proof(path, "old place"), new Proof("Engineering/moved.md", "new place")];
  await from.refresh();
  from.type("Typed. " + docOf(FLOW));
  await api.rename(path, "Engineering/moved.md");
  draftGoesAlong(from, to);
  await to.refresh();
  await to.savedDocument();
  expect(from.snapshot().draft).toBeUndefined();
  expect((await api.doc("Engineering/moved.md")).markdown).toMatch(/^Typed\. /);
  await api.rename("Engineering/moved.md", path);
});
