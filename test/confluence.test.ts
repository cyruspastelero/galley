import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { buildCopy } from "../src/core/document.js";
import { saysTheSame } from "../src/confluence/compare.js";

// Both must resolve to the same CommonJS copy of prosemirror-model, or its instanceof checks fail.
const require = createRequire(import.meta.url);
const { DOMParser } = require("prosemirror-model") as typeof import("prosemirror-model");
const { defaultSchema } = require("@atlaskit/adf-schema/schema-default") as typeof import("@atlaskit/adf-schema/schema-default");

interface Node {
  type: string;
  attrs?: Record<string, unknown>;
  content?: Node[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
}

/** Pastes into the schema Confluence's editor is built on and returns the blocks it recognised. */
function paste(markdown: string): Node[] {
  const { html } = buildCopy("plans/doc.md", markdown, "confluence");
  const { document } = new JSDOM(html).window;
  return (DOMParser.fromSchema(defaultSchema).parse(document.body).toJSON() as Node).content ?? [];
}
const types = (nodes: Node[] | undefined): string[] => (nodes ?? []).map((node) => node.type);
const textOf = (node: Node | undefined): string => node?.text ?? (node?.content ?? []).map(textOf).join("");
function find(nodes: Node[], type: string): Node[] {
  return nodes.flatMap((node) => [...(node.type === type ? [node] : []), ...find(node.content ?? [], type)]);
}

describe("comparing code copied to Confluence", () => {
  it.each([
    ["indentation", "if ready:\n    report()\n    deploy()", "if ready:\n    report()\ndeploy()"],
    ["line endings", "build()\ntest()", "build() test()"],
    ["leading spaces", "    deploy()", "deploy()"],
    ["trailing newlines", "deploy()\n", "deploy()"],
  ])("checks %s literally", (_, before, after) => {
    const code = (text: string) => [{ type: "codeBlock", attrs: { language: "python" }, content: [{ type: "text", text }] }];
    expect(saysTheSame(code(before), code(after), (href) => href)).toBe(false);
  });
});

describe("pasting into Confluence", () => {
  it.each([
    ["NOTE", "info"],
    ["TIP", "success"],
    ["IMPORTANT", "note"],
    ["WARNING", "warning"],
    ["CAUTION", "error"],
  ])("turns a %s alert into a native %s panel", (alert, panelType) => {
    const [panel, ...rest] = paste(`> [!${alert}]\n> Read **this**.\n>\n> - one`);
    expect(panel).toMatchObject({ type: "panel", attrs: { panelType } });
    expect(types(panel?.content)).toEqual(["paragraph", "bulletList"]);
    expect(textOf(panel)).toBe("Read this.one");
    expect(rest).toEqual([]);
  });

  it("turns a decision alert into a native decision", () => {
    const [list] = paste("> [!DECISION]\n> Use Postgres.");
    expect(list?.type).toBe("decisionList");
    expect(textOf(list)).toBe("Use Postgres.");
  });

  it("turns checkboxes into action items, with nesting and state", () => {
    const [list] = paste("- [x] Ship\n  - [ ] Tell `ops`\n- [ ] Rest");
    expect(types(list?.content)).toEqual(["taskItem", "taskList", "taskItem"]);
    expect(find([list!], "taskItem").map((item) => [textOf(item), item.attrs?.["state"]])).toEqual([
      ["Ship", "DONE"],
      ["Tell ops", "TODO"],
      ["Rest", "TODO"],
    ]);
  });

  it("keeps blocks an action item cannot hold, in order", () => {
    const blocks = paste("- [ ] Run\n\n  ```sh\n  make\n  ```\n- [ ] Next");
    expect(types(blocks)).toEqual(["taskList", "codeBlock", "taskList"]);
  });

  it("turns details into an expand, including one inside another", () => {
    const [outer] = paste("<details>\n<summary>Why <b>so</b></summary>\n\nBecause.\n\n<details><summary>More</summary>\n\nDeep\n\n</details>\n\n</details>");
    expect(outer).toMatchObject({ type: "expand", attrs: { title: "Why so" } });
    expect(outer?.content?.[1]).toMatchObject({ type: "nestedExpand", attrs: { title: "More" } });
  });

  it("turns status and date tokens into lozenges, also inside tables", () => {
    const [table] = paste("| Item | State | Due |\n|---|---|---:|\n| API | {status:green:Done} | {date:2026-12-28} |");
    expect(find([table!], "status")[0]?.attrs).toMatchObject({ text: "Done", color: "green" });
    expect(find([table!], "date")[0]?.attrs).toMatchObject({ timestamp: String(Date.UTC(2026, 11, 28)) });
    expect(types(find([table!], "tableRow")[0]?.content)).toEqual(["tableHeader", "tableHeader", "tableHeader"]);
    expect(find([table!], "tableCell")[2]?.content?.[0]?.marks).toEqual([{ type: "alignment", attrs: { align: "end" } }]);
  });

  it("keeps code exactly as written, with its language", () => {
    const [code] = paste("```typescript\nif (a < b) {\n\n  go(\"&amp;\");\n}\n```");
    expect(code).toMatchObject({ type: "codeBlock", attrs: { language: "typescript" } });
    expect(textOf(code)).toBe('if (a < b) {\n\n  go("&amp;");\n}');
  });

  it("keeps text styles and links", () => {
    const [paragraph] = paste("**b** *i* ~~s~~ `c` H<sub>2</sub> <u>u</u> [l](https://example.com)");
    const marks = (paragraph?.content ?? []).flatMap((node) => node.marks?.map((mark) => mark.type) ?? []);
    expect(marks).toEqual(["strong", "em", "strike", "code", "subsup", "underline", "link"]);
  });

  it("keeps nested and numbered lists", () => {
    const [list] = paste("3. three\n   - inner\n4. four");
    expect(list).toMatchObject({ type: "orderedList", attrs: { order: 3 } });
    expect(types(list?.content?.[0]?.content)).toEqual(["paragraph", "bulletList"]);
  });

  it("leaves a numbered marker for each picture and diagram", () => {
    const markdown = "![Flow](img/flow.png)\n\n```mermaid\ngraph TD; A-->B\n```";
    expect(paste(markdown).map(textOf)).toEqual(["[Image 1: Flow]", "[Diagram 2]"]);
    expect(buildCopy("plans/doc.md", markdown, "confluence").assets).toMatchObject([
      { index: 1, kind: "image", src: "/files/plans/img/flow.png" },
      { index: 2, kind: "diagram", code: "graph TD; A-->B" },
    ]);
  });

  it("leaves the title to Confluence's title field and says so", () => {
    const result = buildCopy("a.md", "---\nstatus: draft\n---\n# My plan\n\nText", "confluence");
    expect(result.html).not.toContain("My plan");
    expect(result.notes[0]?.message).toContain("Title: My plan");
    expect(result.text).toBe("# My plan\n\nText");
  });
});
