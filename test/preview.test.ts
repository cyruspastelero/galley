import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { buildCopy, buildDoc } from "../src/core/document.js";
import { fillTemplate, templates } from "../src/core/templates.js";

const htmlOf = (markdown: string): string => buildDoc("plans/a.md", markdown, "").blocks.map((block) => block.html).join("");

const HOSTILE = [
  "<script>alert(1)</script>",
  "text <img src=x onerror=alert(1)> text",
  "[x](javascript:alert(1)) [y](data:text/html,x) ![z](javascript:alert(1))",
  '![a" onerror="alert(1)](x.png)',
  '```"><script>alert(1)</script>\nx\n```',
  '<details><summary>"><script>alert(1)</script></summary>\n\n<iframe src=x></iframe>\n\n</details>',
  "<kbd onclick=alert(1)>x</kbd> {status:red:<b>x</b>}",
  "[x]: javascript:alert(1)\n\n[x]",
].join("\n\n");

describe("hostile documents", () => {
  it.each([
    ["preview", htmlOf(HOSTILE)],
    ["confluence", buildCopy("a.md", HOSTILE, "confluence").html],
    ["google", buildCopy("a.md", HOSTILE, "google").html],
  ])("cannot run script in %s", (_target, html) => {
    const { document } = new JSDOM(html).window;
    expect(document.querySelectorAll("script, iframe, object, embed")).toHaveLength(0);
    for (const element of document.querySelectorAll("*")) {
      for (const { name, value } of element.attributes) {
        expect(name).not.toMatch(/^on/);
        if (name === "href" || name === "src") expect(value).not.toMatch(/^(javascript|data):/i);
      }
    }
  });

  it("does not load pictures from the web", () => {
    expect(htmlOf("![pixel](https://tracker.example/p.png)")).not.toContain("<img");
  });
});

describe("preview", () => {
  it("links to other docs inside the app and resolves pictures beside the doc", () => {
    expect(htmlOf("[b](../b.md)")).toContain('href="#/b.md"');
    expect(htmlOf("![p](img/a b.png)".replace(" b", "%20b"))).toContain('src="/files/plans/img/a%20b.png"');
  });

  it("gives repeated headings and repeated blocks distinct ids", () => {
    const doc = buildDoc("a.md", "## Same\n\ntext\n\n## Same\n\ntext", "");
    expect(doc.headings.map((heading) => heading.slug)).toEqual(["same", "same-1"]);
    expect(new Set(doc.blocks.map((block) => block.key)).size).toBe(4);
  });

  it("reports what will not survive, with the line", () => {
    const { notes } = buildDoc("a.md", "ok\n\n<div>raw</div>\n\n{date:2026-02-31}", "");
    expect(notes.map(({ level, line }) => [level, line])).toEqual([["warning", 3], ["warning", 5]]);
  });

  it("survives broken frontmatter and an unclosed details tag", () => {
    const doc = buildDoc("a.md", "---\ntitle: [x\n---\n\n# Hi\n\n<details>\n\ntext", "");
    expect(doc.title).toBe("Hi");
    expect(doc.notes[0]?.message).toContain("frontmatter");
    expect(doc.blocks.at(-1)?.html).toBe("<p>text</p>");
  });

  it.each(templates.map(({ id }) => id))("ships a %s template with nothing to warn about", (id) => {
    const doc = buildDoc("a.md", fillTemplate(id, "My doc", "2026-01-31") ?? "", "");
    expect(doc.title).toBe("My doc");
    expect(doc.notes.filter((note) => note.level === "warning")).toEqual([]);
  });
});
