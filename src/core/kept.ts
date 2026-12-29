import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { withoutFrontmatter } from "./frontmatter.js";
import { isNestedTooDeeply } from "./nesting.js";
import { withinLimit } from "./time-limit.js";

const KEPT = /\{kept:([^{}\n]+)\}/gi;

/**
 * For a copy that has no page. The parts that only the page has become plain words, so they cannot stand for a part of any
 * page later. `count` is how many there were. Code stays as it is.
 */
export function withoutKept(markdown: string): { markdown: string; count: number } {
  const body = withoutFrontmatter(markdown);
  const offset = markdown.length - body.length;
  let count = 0;
  const replace = (text: string): string =>
    text.replace(KEPT, (_, name: string) => {
      count += 1;
      return `(${name.trim()}: only on the Confluence page)`;
    });
  if (!KEPT.test(body)) return { markdown, count };
  KEPT.lastIndex = 0;
  const spans = isNestedTooDeeply(body) ? null : withinLimit(() => textSpans(fromMarkdown(body, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] })));
  if (!spans || !markdown.endsWith(body)) return { markdown: replace(markdown), count };
  let result = "";
  let next = 0;
  for (const { start, end } of spans.value) {
    result += body.slice(next, start) + replace(body.slice(start, end));
    next = end;
  }
  return { markdown: markdown.slice(0, offset) + result + body.slice(next), count };
}

function textSpans(node: Nodes): { start: number; end: number }[] {
  if (node.type === "text") return [{ start: node.position?.start.offset ?? 0, end: node.position?.end.offset ?? 0 }];
  return "children" in node ? node.children.flatMap(textSpans) : [];
}
