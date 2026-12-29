// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { PageComparison, type Comparison } from "./PageComparison";

const sample: Comparison = {
  before: "Today\nInvite 10 teams on Monday.\nKeep the link.",
  after: "Today\nInvite 50 teams on Monday.\nKeep the link.\nAsk for feedback.",
  beforeTitle: "Trial plan",
  afterTitle: "Launch plan",
  version: 14,
  url: "https://example.atlassian.net/wiki/pages/42",
  notes: [],
  approval: "for-the-request-only",
};
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  root.unmount();
  container.remove();
});
function show(changes: Partial<Comparison> = {}) {
  flushSync(() => root.render(createElement(PageComparison, { comparison: { ...sample, ...changes } })));
}
const text = (selector: string) => container.querySelector(selector)?.textContent ?? "";
const rows = () => [...container.querySelectorAll<HTMLElement>("[data-comparison-row]")];
const sides = (side: string) => [...container.querySelectorAll<HTMLElement>(`[data-side="${side}"] [data-text]`)].map((item) => item.textContent);
function press(label: string) {
  const button = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  expect(button?.type).toBe("button");
  flushSync(() => button!.click());
}

it("aligns the page titles and highlights changed words without counting the title as a body line", () => {
  show();
  expect(text('[role="columnheader"]')).toContain("Confluence v14");
  expect(container.querySelector("a")?.href).toBe(sample.url);
  expect(container.textContent).toContain("Proposed");
  expect(text('[role="status"]')).toMatch(/Title changed.*2 added.*1 removed/);
  expect(rows()).toHaveLength(5);
  expect([...rows()[0]!.querySelectorAll("mark")].map((part) => part.textContent)).toEqual(["Trial", "Launch"]);
  expect([...rows()[2]!.querySelectorAll("mark")].map((part) => part.textContent)).toEqual(["10", "50"]);
  expect(rows()[4]!.querySelector('[data-side="before"] [data-text]')).toBeNull();
  expect(rows()[4]!.textContent).toContain("Ask for feedback.");
  expect(container.innerHTML).not.toContain(sample.approval);
});

it("keeps repeated lines, whitespace, empty lines and moved lines in each side’s original order", () => {
  const before = ["Top", "", "Same", "Same", "  print()", "Bottom", ""];
  const after = ["Top", "", "Same", "Bottom", "    print()", "Same", "", "New"];
  show({ before: before.join("\r\n") + "\r\n", after: after.join("\n") + "\n" });
  expect(sides("before")).toEqual([sample.beforeTitle, ...before]);
  expect(sides("after")).toEqual([sample.afterTitle, ...after]);
  const changes = rows().filter((row) => row.dataset.change !== undefined);
  expect(changes.some((row) => row.textContent?.includes("−"))).toBe(true);
  expect(changes.some((row) => row.textContent?.includes("+"))).toBe(true);
});

it("matching paragraph breaks stay unchanged when paragraphs are inserted on both ends", () => {
  const before = "First\n\nSecond\n\nThird";
  show({ before, after: "Introduction\n\n" + before + "\n\nClosing", afterTitle: sample.beforeTitle });
  expect(text('[role="status"]')).toBe("+4 added");
  expect(rows().filter((row) => row.hasAttribute("data-change"))).toHaveLength(4);
});

it("a single jump still returns to the change after the reader scrolls elsewhere", () => {
  show({ before: "Keep\nOld", after: "Keep\nNew", afterTitle: sample.beforeTitle });
  const region = container.querySelector<HTMLElement>('[role="region"]')!;
  press("Next change");
  region.scrollTop = 400;
  press("Next change");
  expect(region.scrollTop).toBe(0);
});

it("a very long edited line remains readable without creating thousands of word marks", () => {
  const before = "one ".repeat(12_000);
  const after = "two ".repeat(12_000);
  show({ before, after, afterTitle: sample.beforeTitle });
  expect(sides("before").at(-1)).toBe(before);
  expect(sides("after").at(-1)).toBe(after);
  expect(container.querySelectorAll("mark").length).toBeLessThan(10);
});

it("distinguishes an empty page and a title-only change from unchanged text, keeping notes visible", () => {
  show({ before: "", after: "", beforeTitle: "Same", afterTitle: "Same", notes: ["The Jira macro cannot be previewed."] });
  expect(text('[role="status"]')).toContain("No title or text changes");
  expect(text('[role="note"]')).toContain("Jira macro");
  expect(container.textContent).toContain("No body text");
  expect(container.querySelector("button")).toBeNull();
  show({ before: "", after: "" });
  expect(text('[role="status"]')).toContain("Title changed");
  expect(text('[role="status"]')).not.toMatch(/added|removed/);
  show({ before: "One\nTwo\n", after: "", afterTitle: sample.beforeTitle });
  expect(text('[role="status"]')).toContain("2 removed");
  expect(sides("after")).toEqual([sample.beforeTitle]);
});

it("uses one scroll region and steps between changed sections without moving keyboard focus", () => {
  show();
  const region = container.querySelector<HTMLElement>('[role="region"]')!;
  expect(region.tabIndex).toBe(0);
  expect(region.querySelectorAll('[role="columnheader"]')).toHaveLength(2);
  const next = container.querySelector<HTMLButtonElement>('[aria-label="Next change"]')!;
  next.focus();
  press("Next change");
  expect(container.querySelector("[data-active]")).toBe(rows()[0]);
  press("Next change");
  expect(container.querySelector("[data-active]")).toBe(rows()[2]);
  expect(document.activeElement).toBe(next);
  press("Previous change");
  press("Previous change");
  expect(container.querySelector("[data-active]")).toBe(rows()[4]);
});

it("the selected change uses a stronger row tint without an accent stripe", () => {
  const sheet = document.createElement("style");
  sheet.textContent = ["tokens.css", "page-comparison.css"].map((file) => readFileSync(new URL(file, import.meta.url), "utf8")).join("\n");
  document.head.appendChild(sheet);
  try {
    show();
    const cells = [...rows()[0]!.querySelectorAll<HTMLElement>('[role="cell"]')];
    const normal = cells.map((cell) => getComputedStyle(cell).getPropertyValue("--line"));
    expect(normal).toHaveLength(2);
    expect(normal).not.toContain("");
    press("Next change");
    for (const [index, cell] of cells.entries()) {
      const active = getComputedStyle(cell);
      expect(active.getPropertyValue("--line")).not.toBe(normal[index]);
      expect(active.boxShadow).not.toContain("inset");
    }
  } finally {
    sheet.remove();
  }
});

it("renders unusual Markdown and warnings literally and never opens invalid links", () => {
  const code = "<img src=x onerror=alert(1)>";
  show({ beforeTitle: code, after: code, notes: [code], url: "javascript:alert(1)" });
  expect(container.querySelector("img, script, a")).toBeNull();
  expect(text('[role="note"]')).toContain(code);
  expect(sides("before")[0]).toBe(code);
  expect(sides("after")).toContain(code);
});

it("bounds the rendered rows and lets the reader reach distant edits and every page", () => {
  const before = Array.from({ length: 10_000 }, (_, index) => "Line " + index);
  const after = before.with(-1, "Updated last line");
  show({ beforeTitle: "Same", afterTitle: "Same", before: before.join("\n"), after: after.join("\n") });
  expect(rows().length).toBeLessThan(500);
  expect(text('[role="status"]')).toMatch(/1 added.*1 removed/);
  press("Next change");
  expect(text("[data-active]")).toContain("Updated last line");
  press("Previous rows");
  expect(container.textContent).not.toContain("Updated last line");
  press("Next rows");
  expect(container.textContent).toContain("Updated last line");
});
