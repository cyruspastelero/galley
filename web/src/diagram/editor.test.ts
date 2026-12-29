// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { afterEach, expect } from "vitest";
import { api } from "../api";
import { button, path, test, waitFor } from "../testDesk";
import { Proof } from "../proof";
import { targetIn } from "./fence";
import { saveDiagram } from "./save";
import { FLOW, click, dialog, docOf, editButtons, hit, isClosed, onDisk, open, press, rename, write } from "./testEditor";
import { step } from "./useHistory";


afterEach(async () => {
  if (!dialog()) return;
  button("Cancel").click();
  await isClosed();
});

test("a box is renamed by clicking on it, and only that line of the file changes", async () => {
  await open(docOf(FLOW));
  await rename("A", 'Say "hi"; [now]');
  button("Done").click();
  await isClosed();
  const [before, after] = [docOf(FLOW).split("\n"), (await onDisk()).split("\n")];
  expect(after).toHaveLength(before.length);
  expect(after.filter((line, index) => line !== before[index])).toEqual([expect.stringContaining("--> B[Finish]")]);
  await waitFor(() => expect(document.activeElement).toBe(editButtons()[0]));
});

test("cancel leaves the file as it was", async () => {
  await open(docOf(FLOW));
  await rename("A", "Other");
  button("Cancel").click();
  await isClosed();
  expect(await onDisk()).toBe(docOf(FLOW));
});

test("escape asks before it throws changes away", async () => {
  await open(docOf(FLOW));
  await rename("A", "Other");
  press(dialog()!.querySelector("textarea")!, "Escape");
  await waitFor(() => expect(dialog()!.querySelector("textarea")).toBeNull());
  press(dialog()!.querySelector(".desk")!, "Escape");
  await waitFor(() => button("Discard"));
  button("Keep editing").click();
  await waitFor(() => button("Done"));
  expect(hit("A").getAttribute("aria-label")).toBe("Other, box");
});

test("undo and redo step through the changes", async () => {
  await open(docOf(FLOW));
  await rename("A", "Other");
  button("Undo").click();
  await waitFor(() => expect(hit("A").getAttribute("aria-label")).toBe("Start, box"));
  press(dialog()!.querySelector(".desk")!, "z", { metaKey: true, shiftKey: true });
  await waitFor(() => expect(hit("A").getAttribute("aria-label")).toBe("Other, box"));
});

test("typing a word is one step to undo, and a pause starts the next", () => {
  let history = { past: [] as string[], text: "", future: [] as string[], at: 0 };
  for (const [text, at] of [["a", 100], ["ab", 200], ["abc", 5000]] as const) history = step(history, { do: "write", text, key: "words", at });
  expect(history.past).toEqual(["", "ab"]);
});

test("a next step is added, connected and deleted with the keyboard alone", async () => {
  await open(docOf(FLOW));
  await waitFor(() => hit("B"));
  press(hit("B"), "Enter");
  await waitFor(() => button("Add next step"));
  button("Add next step").click();
  await waitFor(() => expect(document.activeElement?.localName).toBe("textarea"));
  await waitFor(() => expect(dialog()!.querySelectorAll('[data-hit="box"]')).toHaveLength(3));
  button("Connect to…").click();
  await waitFor(() => expect(hit("A").getAttribute("aria-label")).toBe("Connect to Start"));
  press(hit("A"), "Enter");
  await waitFor(() => expect(dialog()!.querySelectorAll('[data-hit="arrow"]')).toHaveLength(3));
  press(hit("A"), "Enter");
  await waitFor(() => expect(hit("A").getAttribute("aria-pressed")).toBe("true"));
  press(hit("A"), "Delete");
  await waitFor(() => expect(dialog()!.querySelectorAll('[data-hit="box"]')).toHaveLength(2));
});

test("work goes into the newest file when the text around the diagram changed", async () => {
  await open(docOf(FLOW));
  await rename("A", "Mine");
  await write("New opening.\n\n" + docOf(FLOW), false);
  button("Done").click();
  await isClosed();
  expect(await onDisk()).toMatch(/^New opening\.[\s\S]*Mine[\s\S]*The end\.\n$/);
});

for (const isSeen of [true, false]) {
  test(`when an agent rewrote the same diagram, the reader chooses (${isSeen ? "seen at once" : "seen on saving"})`, async () => {
    const theirs = FLOW.replace("Finish", "Agent's end");
    await open(docOf(FLOW));
    await rename("A", "Mine");
    await write(docOf(theirs), isSeen);
    if (!isSeen) button("Done").click();
    await waitFor(() => button("Use the file’s"));
    expect(button("Done").disabled).toBe(true);
    expect(await onDisk()).toBe(docOf(theirs));
    button("Keep mine").click();
    await waitFor(() => expect(button("Done").disabled).toBe(false));
    button("Done").click();
    await isClosed();
    const saved = await onDisk();
    expect(saved).toContain("Mine");
    expect(saved).not.toContain("Agent's end");
  });
}

test("taking the file's version can be undone", async () => {
  await open(docOf(FLOW));
  await rename("A", "Mine");
  await write(docOf(FLOW.replace("Start", "Theirs")));
  await waitFor(() => button("Use the file’s"));
  button("Use the file’s").click();
  await waitFor(() => expect(hit("A").getAttribute("aria-label")).toBe("Theirs, box"));
  button("Undo").click();
  await waitFor(() => expect(hit("A").getAttribute("aria-label")).toBe("Mine, box"));
});

test("a diagram that was removed from the doc is not put back by itself, and its text can be copied", async () => {
  await open(docOf(FLOW));
  await rename("A", "Mine");
  await write(docOf());
  await waitFor(() => button("Copy text"));
  expect(button("Done").disabled).toBe(true);
  expect(await onDisk()).toBe(docOf());
});

test("of two equal diagrams the second one is edited", async () => {
  await open(docOf(FLOW, FLOW), 1);
  await rename("A", "Second");
  button("Done").click();
  await isClosed();
  const [, first, second] = (await onDisk()).split("```mermaid");
  expect(first).toContain("Start");
  expect(second).toContain("Second");
});

test("another kind of diagram is edited as text, with its mistake shown at the line", async () => {
  const code = "sequenceDiagram\n  Ann->>Bob: Hi";
  await open(docOf(code));
  const content = await waitFor(() => dialog()!.querySelector<HTMLElement>(".cm-content") ?? expect.fail("No text"));
  const { EditorView } = await import("@codemirror/view");
  const editor = EditorView.findFromDOM(content)!;
  editor.dispatch({ changes: { from: editor.state.doc.length, insert: "\n  Bob->>" } });
  await waitFor(() => expect(dialog()!.querySelector("#diagram-problem")!.textContent).toMatch(/^Line 3: /));
  expect(dialog()!.querySelector(".problem-line")).toBeTruthy();
  button("Done").click();
  await waitFor(() => expect(dialog()!.textContent).toContain("Not saved."));
  expect(await onDisk()).toBe(docOf(code));
  editor.dispatch({ changes: { from: editor.state.doc.length, insert: "Ann: Hello" } });
  await waitFor(() => expect(dialog()!.querySelector("#diagram-problem")!.textContent).toBe(""));
  button("Done").click();
  await isClosed();
  expect(await onDisk()).toBe(docOf(code + "\n  Bob->>Ann: Hello"));
});

test("an empty diagram starts from an example", async () => {
  await open(docOf(""));
  await waitFor(() => expect(dialog()!.querySelector(".starters button")).toBeTruthy());
  dialog()!.querySelector<HTMLElement>(".starters button")!.click();
  await waitFor(() => expect(dialog()!.querySelector(".starters")).toBeNull());
  button("Done").click();
  await isClosed();
  expect((await onDisk()).length).toBeGreaterThan(docOf("").length + 20);
});

test("a picture has no button to edit it as a diagram", async () => {
  await write("# Webhook delivery\n\n![A chart](chart.png)\n\nThe end.\n");
  await waitFor(() => expect(document.querySelector("article img")).toBeTruthy());
  expect(editButtons()).toEqual([]);
});

test("unsaved typing in the doc survives together with the diagram when the file changed too", async () => {
  await write(docOf(FLOW));
  const proof = new Proof(path, "a test of its own");
  await proof.refresh();
  proof.type("Typed before. " + docOf(FLOW));
  await write("An agent's line.\n\n" + docOf(FLOW), false);
  const code = FLOW.replace("Start", "Mine");
  expect(await saveDiagram(proof, targetIn(docOf(FLOW), FLOW, 0), code)).toEqual({ state: "pending" });
  expect(proof.snapshot().draft?.text).toBe("Typed before. " + docOf(code));
  expect(proof.snapshot().conflict?.markdown).toContain("An agent's line.");
  expect(await onDisk()).toContain("An agent's line.");
});

test("the text field stays when everything in it is deleted, so another diagram can be typed", async () => {
  await open(docOf(FLOW));
  await waitFor(() => hit("A"));
  const tab = (name: string) => [...dialog()!.querySelectorAll<HTMLElement>("[role=tab]")].find((one) => one.textContent === name)!;
  tab("Text").click();
  const { EditorView } = await import("@codemirror/view");
  const field = await waitFor(() => dialog()!.querySelector<HTMLElement>(".source .cm-content") ?? expect.fail("No text field"));
  const type = (insert: string) => {
    const view = EditorView.findFromDOM(field)!;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert } });
  };
  type("");
  await waitFor(() => expect(dialog()!.textContent).toContain("Nothing drawn yet"));
  expect(field.isConnected).toBe(true);
  type("flowchart LR\n  New --> Diagram");
  await waitFor(() => hit("New"));
  type("");
  tab("Controls").click();
  await waitFor(() => expect(dialog()!.textContent).toContain("Start from an example"));
});
