import { expect } from "vitest";
import { api } from "../api";
import { Events, button, path, waitFor } from "../testDesk";

export const FLOW = "flowchart LR\n  A[Start] --> B[Finish]\n  %% keep me";
export const docOf = (...codes: string[]) => ["# Webhook delivery", ...codes.map((code) => "```mermaid\n" + code + "\n```"), "The end."].join("\n\n") + "\n";
export const onDisk = async () => (await api.doc(path)).markdown;
export async function write(markdown: string, isSeen = true) {
  await api.save(path, markdown, (await api.doc(path)).hash);
  if (isSeen) Events.stream.change();
}
export const dialog = () => document.querySelector<HTMLDialogElement>("dialog.diagram-editor");
export const editButtons = () => [...document.querySelectorAll<HTMLElement>(".diagram [data-edit-diagram]")];
export const hit = (id: string) => {
  const found = document.querySelector<SVGElement>(`[data-id="${id}"][data-hit]`);
  if (!found) throw new Error("Not in the drawing: " + id);
  return found;
};
export const click = (target: Element) => target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
export const press = (target: Element, key: string, more: KeyboardEventInit = {}) => target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more }));
export async function typeWords(words: string) {
  const field = await waitFor(() => dialog()!.querySelector("textarea") ?? expect.fail("No words field"));
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, words);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}
export async function open(markdown: string, index = 0) {
  await write(markdown);
  const codes = markdown.split("```mermaid").length - 1;
  await waitFor(() => {
    expect(document.querySelector("article")!.textContent).toContain("The end.");
    expect(editButtons()).toHaveLength(codes);
  });
  await new Promise((done) => setTimeout(done, 50));
  editButtons()[index]!.click();
  await waitFor(() => expect(dialog()).toBeTruthy());
}
export async function rename(id: string, words: string) {
  await waitFor(() => hit(id));
  click(hit(id));
  await typeWords(words);
  await waitFor(() => expect(hit(id).getAttribute("aria-label")).toContain(words));
}
export const isClosed = () => waitFor(() => expect(dialog()).toBeNull());
