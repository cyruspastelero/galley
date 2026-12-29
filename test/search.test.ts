import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { DocStore } from "../src/server/store.js";

let root: string;
let store: DocStore;
const put = (path: string, markdown: string) => writeFile(join(root, path), markdown);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "galley-search-"));
  store = await DocStore.open(root);
});
afterEach(() => rm(root, { recursive: true }));

it("finds literal text anywhere in a long line and shows the words around it", async () => {
  const padding = "more text ".repeat(5_000);
  await put("notes.md", `# Notes\n\n${padding}before Plan (A+B)? after ${padding}\n${padding}last Plan (A+B)?\n`);
  const results = await store.search("   pLaN (a+b)?  ");
  expect(results).toHaveLength(1);
  const { matches } = results[0]!;
  expect(matches.map(({ line }) => line)).toEqual([3, 4]);
  expect(matches[0]!.text).toContain("before Plan (A+B)? after");
  expect(matches[1]!.text.endsWith("last Plan (A+B)?")).toBe(true);
  for (const { text } of matches) expect(text.length).toBeLessThanOrEqual(200);
});

it("keeps the original characters around a match when folding case changes the line length", async () => {
  const stars = "🌟".repeat(150);
  await put("notes.md", `# Notes\n${"İ".repeat(500)}${stars}請求書${stars}\n`);
  const results = await store.search("請求書");
  expect(results).toHaveLength(1);
  const text = results[0]!.matches[0]!.text;
  expect(text).toContain("🌟請求書🌟");
  expect(text).not.toMatch(/[\uD800-\uDFFF]/u);
  expect(text.length).toBeLessThanOrEqual(200);
});

it("keeps the match itself when it needs the full excerpt", async () => {
  const needle = "0123456789".repeat(20);
  await put("notes.md", `# Notes\nBefore ${needle} after\n`);
  expect((await store.search(needle))[0]?.matches).toEqual([{ line: 2, text: needle }]);
});

it("preserves raw headings, front matter and the first five matching line numbers", async () => {
  await put("notes.md", "---\r\nstatus: Draft\r\n---\r\n# Draft\r\n\r\n  Draft one  \r\nDraft two\r\nDraft three\r\nDraft four");
  expect(await store.search("draft")).toEqual([{
    path: "notes.md", title: "Draft", matches: [
      { line: 2, text: "status: Draft" },
      { line: 4, text: "# Draft" },
      { line: 6, text: "Draft one" },
      { line: 7, text: "Draft two" },
      { line: 8, text: "Draft three" },
    ],
  }]);
  expect(await store.search("  ")).toEqual([]);
});

it("orders title matches by relevance, then content, then path, with stable ties", async () => {
  await put("a-policy.md", "# Introduction");
  await put("b.md", "# First\n\nThis policy applies.");
  await put("c.md", "# Second\n\nSee the policy.");
  await put("d.md", "# Data policy");
  await put("e.md", "# Policy handbook");
  await put("f.md", "# Policy");
  const results = await store.search("  POLICY  ");
  expect(results.map(({ path }) => path)).toEqual(["f.md", "e.md", "d.md", "b.md", "c.md", "a-policy.md"]);
  expect(results.at(-1)?.matches).toEqual([]);
});

it("limits the ranked list to fifty, keeping a better match at the end of the folder", async () => {
  await Promise.all(Array.from({ length: 52 }, (_, index) => put(`target-${index}.md`, "# Notes")));
  await put("z.md", "# Target");
  const results = await store.search("target");
  expect(results).toHaveLength(50);
  expect(results[0]?.path).toBe("z.md");
});
