import { expect, test } from "vitest";
import { buildDoc } from "../../../src/core/document";
import { findFences, locate, replaceFence, targetIn } from "./fence";

const codesOf = (markdown: string) => buildDoc("a.md", markdown, "").assets.filter(({ kind }) => kind === "diagram").map(({ code }) => code);
const FLOW = "flowchart LR\n  a --> b\n\n  b --> c";

const DOCS = {
  plain: `# T\n\n\`\`\`mermaid\n${FLOW}\n\`\`\`\n\nEnd\n`,
  windows: `# T\r\n\r\n\`\`\`mermaid\r\n${FLOW.replaceAll("\n", "\r\n")}\r\n\`\`\`\r\n\r\nEnd\r\n`,
  frontmatter: `---\ntitle: x\n---\n\n~~~~ Mermaid title="x"\n${FLOW}\n~~~~`,
  quote: `> [!NOTE]\n> Look:\n>\n> \`\`\`mermaid\n> flowchart LR\n>   a --> b\n>\n>   b --> c\n> \`\`\`\n> after`,
  list: `- one\n\n  \`\`\`mermaid\n  flowchart LR\n    a --> b\n\n    b --> c\n  \`\`\`\n- two`,
  details: `<details><summary>More</summary>\n\n\`\`\`mermaid\n${FLOW}\n\`\`\`\n\n</details>\n`,
  unclosed: `# T\n\n\`\`\`mermaid\n${FLOW}`,
  indented: `  \`\`\`mermaid\n  flowchart LR\n    a --> b\n\n    b --> c\n  \`\`\``,
  shown: `\`\`\`\`md\n\`\`\`mermaid\n${FLOW}\n\`\`\`\n\`\`\`\`\n\n\`\`\`mermaid\n${FLOW}\n\`\`\`\n`,
};

test("a diagram is found where the reader sees it: plain, in a quote, a list or a fold", () => {
  for (const [name, markdown] of Object.entries(DOCS)) expect(findFences(markdown).map(({ code }) => code), name).toEqual(codesOf(markdown));
});

test("writing a diagram back changes its own lines and nothing around them", () => {
  for (const [name, markdown] of Object.entries(DOCS)) {
    const [code] = codesOf(markdown) as [string];
    expect(replaceFence(markdown, 0, code), name).toBe(markdown);
    const next = code.replace("a --> b", "a --> x") + (markdown.includes("\r\n") ? "\r\n" : "\n") + "  c --> d";
    const changed = replaceFence(markdown, 0, next);
    expect(codesOf(changed), name).toEqual([next]);
    const [first, last] = [markdown.lastIndexOf("a --> b"), markdown.lastIndexOf("b --> c") + 7];
    expect(changed.startsWith(markdown.slice(0, first)), name).toBe(true);
    expect(changed.endsWith(markdown.slice(last)), name).toBe(true);
  }
});

test("an empty block can be filled, and a filled one emptied", () => {
  for (const markdown of ["```mermaid\n```\n", "```mermaid\n\n```", "x\n\n```mermaid", "> ```mermaid\n> ```"]) {
    const filled = replaceFence(markdown, 0, FLOW);
    expect(codesOf(filled), markdown).toEqual([FLOW]);
  }
});

test("a fence inside the diagram's text cannot close it", () => {
  const code = "flowchart LR\n```\n  a";
  expect(codesOf(replaceFence(DOCS.plain, 0, code))).toEqual([code]);
});

const doc = (...codes: string[]) => codes.map((code) => "```mermaid\n" + code + "\n```\n").join("\ntext\n\n");

test("the same diagram is found after the doc changed around it", () => {
  const target = targetIn(doc("a", "b"), "b", 0);
  expect(locate("New opening.\n\n" + doc("a", "b"), target)).toMatchObject({ state: "here", index: 1 });
  expect(locate(doc("b"), target)).toMatchObject({ state: "here", index: 0 });
  expect(locate(doc("a", "new", "b"), target)).toMatchObject({ state: "here", index: 2 });
  expect(locate(doc("changed", "b"), target)).toMatchObject({ state: "here", index: 1 });
});

test("a diagram that somebody else changed or removed is not overwritten", () => {
  const target = targetIn(doc("a", "b"), "b", 0);
  expect(locate(doc("a", "b2"), target)).toEqual({ state: "changed", index: 1, code: "b2" });
  expect(locate(doc("a"), target)).toEqual({ state: "gone" });
  expect(locate(doc("a2", "b2"), target)).toEqual({ state: "unclear" });
  expect(locate(doc("a", "b2", "c"), target)).toEqual({ state: "unclear" });
});

test("of two equal diagrams only the one that was opened changes", () => {
  const markdown = doc("a", "b", "a");
  const target = targetIn(markdown, "a", 1);
  expect(target.at).toBe(2);
  expect(locate(markdown, target)).toMatchObject({ state: "here", index: 2 });
  expect(locate(doc("a", "b"), target)).toEqual({ state: "unclear" });
  expect(locate(doc("a", "b", "a2"), target)).toEqual({ state: "changed", index: 2, code: "a2" });
  expect(locate(doc("a2", "b", "a"), target)).toMatchObject({ state: "here", index: 2 });
});
