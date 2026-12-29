// @vitest-environment jsdom
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { buildDoc } from "../../src/core/document";
import type { LiveEdit } from "../../src/core/live";
import { liveBlocks } from "./LiveMarker";
import { Proof } from "./proof";
import { Reader, revealLiveLine } from "./Reader";

const path = "Guides/Design #2.md";
const markdown = [
  "---", "status: Draft", "---", "# Design", "",
  "Read the [guide][link]", "before starting.[^1]", "",
  "```ts", "const a = 1;", "  ", "const b = a;", "```", "",
  "[link]: https://example.test", "", "[^1]: The first step.", "",
].join("\r\n");
const doc = buildDoc(path, markdown, "");
const report = (agent: string, line: number | null): LiveEdit => ({ agent, line, path, expiresAt: Date.now() + 60_000 });
const scroll = vi.fn();
const jump = vi.fn();
let root: Root;
let proof: Proof;

beforeEach(() => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  proof = new Proof(path, "test");
  Element.prototype.scrollIntoView = scroll;
});
afterEach(() => {
  root.unmount();
  document.body.replaceChildren();
  vi.clearAllMocks();
});

function show(live: readonly LiveEdit[] = []) {
  flushSync(() => root.render(<Reader doc={doc} proof={proof} proofNow={() => proof} marks={[2]} jump={jump} live={live} />));
}
const paragraph = () => document.querySelector("article p")!.closest(".block")!;

test("the reader gets inclusive source ranges without assigning Markdown to generated status or footnotes", () => {
  expect(doc.blocks.map(({ line, end }) => [line, end])).toEqual([
    [1, undefined], [4, 4], [6, 7], [9, 13], [9, undefined],
  ]);
});

test("the plain-text fallback cannot claim a hidden frontmatter line", () => {
  const deep = buildDoc(path, "---\nstatus: Draft\n---\n" + "> ".repeat(10_000) + "Text", "");
  expect(deep.notes.some((note) => note.message.includes("plain text"))).toBe(true);
  expect(liveBlocks(deep, [report("Kai", 2)]).size).toBe(0);
});

test("live reports share a block without moving focus, scrolling or replacing the marked content", () => {
  show();
  const content = paragraph().querySelector("p");
  const edit = paragraph().querySelector<HTMLButtonElement>(".gutter.marked")!;
  edit.focus();
  show([report("Rina", 7), report("Kai", 7), report("Review agent", 10)]);
  expect(document.querySelectorAll(".live-marker")).toHaveLength(2);
  const marker = paragraph().querySelector(".live-marker")!;
  expect(marker.textContent).toContain("Rina");
  expect(marker.textContent).toContain("Kai");
  expect(marker.textContent).toContain("7");
  expect(document.querySelector("article pre")?.closest(".block")?.querySelector(".live-marker")?.textContent).toContain("Review agent");
  expect(edit.getAttribute("aria-label")).toBe("Change 1. Edit line 6");
  expect(document.activeElement).toBe(edit);
  expect(scroll).not.toHaveBeenCalled();
  expect(jump).not.toHaveBeenCalled();
  show();
  expect(paragraph().querySelector("p")).toBe(content);
  expect(document.querySelector(".live-marker")).toBeNull();
  edit.click();
  expect(jump).toHaveBeenCalledWith(6);
});

test("unmapped lines, expired reports, document-level reports and other documents have no reader marker", () => {
  const unmapped = [0, 1, 2, 3, 5, 8, 11, 14, 15, 17, 18, 19, 7.5];
  show([
    ...unmapped.map((line) => report("Agent", line)),
    report("No line", null),
    { ...report("Gone", 6), expiresAt: 1 },
    { ...report("Elsewhere", 7), path: "other.md" },
  ]);
  expect(document.querySelector(".live-marker")).toBeNull();
  for (const line of unmapped) expect(revealLiveLine(doc, line)).toBe(false);
  expect(scroll).not.toHaveBeenCalled();
});

test("a crowded block retains every name and its precise line in the marker description", () => {
  const name = "A".repeat(48);
  show([report(name, 6), report("B", 7), report("C", 6)]);
  const marker = paragraph().querySelector<HTMLElement>(".live-marker")!;
  expect(marker.textContent).toContain("+1");
  expect(marker.title).toContain(name + " on line 6");
  expect(marker.title).toContain("B on line 7");
  expect(marker.title).toContain("C on line 6");
  expect(marker.getAttribute("aria-label")).toBe(marker.title);
});

test("explicit reveal targets only the matching visible reader and saved block, including the last source line", () => {
  show([report("Kai", 7)]);
  expect(revealLiveLine({ ...doc, path: "other.md" }, 7)).toBe(false);
  expect(revealLiveLine({ ...doc, hash: "old" }, 7)).toBe(false);
  const reader = document.querySelector<HTMLElement>(".reader")!;
  reader.style.display = "none";
  expect(revealLiveLine(doc, 7)).toBe(false);
  reader.style.display = "";
  expect(scroll).not.toHaveBeenCalled();
  expect(revealLiveLine(doc, 7)).toBe(true);
  expect(revealLiveLine(doc, 13)).toBe(true);
  expect(scroll.mock.instances).toEqual([paragraph(), document.querySelector("pre")?.closest(".block")]);
  expect(jump).not.toHaveBeenCalled();
});
