import { describe, expect, it } from "vitest";
import { type AdfNode, htmlToAdf } from "../src/confluence/adf.js";
import { saysTheSame } from "../src/confluence/compare.js";
import { adfToMarkdown } from "../src/confluence/to-markdown.js";
import { buildCopy, buildDoc } from "../src/core/document.js";

const page = (markdown: string): AdfNode[] => htmlToAdf(buildCopy("doc.md", markdown, "confluence").html).content;
const types = (nodes: AdfNode[] | undefined): string[] => (nodes ?? []).map(({ type }) => type);
const warnings = (markdown: string): string[] =>
  buildDoc("doc.md", markdown, "").notes.filter(({ level }) => level === "warning").map(({ message }) => message);
const back = (content: AdfNode[]) => adfToMarkdown("Doc", content, { picture: () => null, link: (href) => href });
const COLUMNS = "{columns}\n\n## Now\n\nSlow.\n\n{column}\n\n<details><summary>Why</summary>\n\nBatch.\n\n</details>\n\n{/columns}";

describe("lines wrapped in the file", () => {
  it.each([
    ["a paragraph", "one\ntwo"],
    ["a list", "- one\n  two"],
    ["a panel", "> [!NOTE]\n> one\n> two"],
    ["a decision", "> [!DECISION]\n> one\n> two"],
    ["bold text", "**one\ntwo**"],
  ])("do not break the line on the page in %s", (_name, markdown) => {
    const json = JSON.stringify(page(markdown));
    expect(json).toContain("one two");
    expect(json).not.toContain("hardBreak");
  });

  it("keeps a break the writer asked for", () => {
    expect(JSON.stringify(page("one  \ntwo<br>three")).match(/hardBreak/g)).toHaveLength(2);
  });
});

describe("blocks Confluence fills in", () => {
  it.each([["toc"], ["children"]])("turns {%s} into the Confluence macro", (key) => {
    expect(page(`{${key}}\n\ntext`)[0]).toMatchObject({
      type: "extension",
      attrs: { extensionType: "com.atlassian.confluence.macro.core", extensionKey: key },
    });
  });

  it("says so when one is in a place that cannot hold it", () => {
    for (const markdown of ["see {toc} here", "- {toc}", "> [!NOTE]\n> {children}"]) {
      expect(warnings(markdown)).toHaveLength(1);
      expect(types(page(markdown))).not.toContain("extension");
    }
    expect(warnings("write `{toc}` for a table of contents")).toEqual([]);
  });

  it("leaves it out of Google Docs, and tells the reader", () => {
    const copy = buildCopy("doc.md", "{toc}\n\ntext", "google");
    expect(copy.html).not.toContain("toc");
    expect(copy.notes).toHaveLength(1);
  });
});

describe("columns", () => {
  it("become a Confluence layout, with whole blocks inside", () => {
    const [layout, ...rest] = page(COLUMNS);
    expect(rest).toEqual([]);
    expect(layout?.type).toBe("layoutSection");
    expect(layout?.content?.map(({ attrs }) => attrs?.["width"])).toEqual([50, 50]);
    expect(layout?.content?.map(({ content }) => types(content))).toEqual([["heading", "paragraph"], ["expand"]]);
  });

  it("keeps the headings in the outline", () => {
    expect(buildDoc("doc.md", COLUMNS, "").headings.map(({ text }) => text)).toEqual(["Now"]);
  });

  it.each([
    ["never closed", "{columns}\n\na\n\n{column}\n\nb"],
    ["only one", "{columns}\n\na\n\n{/columns}"],
    ["more than three", "{columns}\n\na\n\n{column}\n\nb\n\n{column}\n\nc\n\n{column}\n\nd\n\n{/columns}"],
    ["inside an expand", `<details><summary>x</summary>\n\n${COLUMNS}\n\n</details>`],
  ])("keep the text and warn when they are %s", (_name, markdown) => {
    expect(warnings(markdown).length).toBeGreaterThan(0);
    const json = JSON.stringify(page(markdown));
    expect(json).not.toContain("layoutSection");
    for (const [word] of markdown.matchAll(/^[a-d]$/gm)) expect(json).toContain(`"${word}"`);
  });
});

describe("importing them again", () => {
  it.each([["{toc}"], ["{children}"], [COLUMNS], ["| A | B | C |\n|---|---:|:---:|\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |"]])("gives back the same page", (markdown) => {
    const content = page(markdown);
    const { markdown: imported, lost } = back(content);
    expect(lost).toEqual([]);
    expect(saysTheSame(page(imported), content, (href) => href)).toBe(true);
  });

  it("does not turn text on a page into a block", () => {
    const { markdown } = back([{ type: "paragraph", content: [{ type: "text", text: "{toc}" }] }]);
    expect(types(page(markdown))).toEqual(["paragraph"]);
  });

  it("notices settings it cannot keep", () => {
    const macro: AdfNode = {
      type: "extension",
      attrs: { extensionType: "com.atlassian.confluence.macro.core", extensionKey: "toc", parameters: { macroParams: { maxLevel: { value: "2" } } } },
    };
    expect(back([macro]).lost).toEqual(["table of contents settings"]);
    const uneven = page(COLUMNS);
    uneven[0]!.content![0]!.attrs = { width: 66.66 };
    uneven[0]!.content![1]!.attrs = { width: 33.33 };
    expect(back(uneven).lost).toEqual(["column widths"]);
  });
});
