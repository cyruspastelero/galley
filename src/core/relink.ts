import { posix } from "node:path";
import type { Nodes } from "mdast";
import { type CompileContext, type Extension, fromMarkdown, type Token } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { withoutFrontmatter } from "./frontmatter.js";
import { classifyLink, encodePath } from "./html.js";
import { isNestedTooDeeply } from "./nesting.js";
import { withinLimit } from "./time-limit.js";

interface Span {
  start: number;
  end: number;
}
export interface LinkEdit extends Span {
  url: string;
  text: string;
}

/**
 * Points links and pictures at the same files after docs move. `moved` maps old paths to new ones.
 * Only the addresses change: every other character of the file stays as the writer left it.
 */
export function relink(markdown: string, from: string, to: string, moved: ReadonlyMap<string, string>): string {
  return applyLinks(markdown, linkEdits(markdown, from, to, moved));
}

/** A move made outside Galley may already have repaired some addresses. The caller can check each one. */
export function linkEdits(markdown: string, from: string, to: string, moved: ReadonlyMap<string, string>): LinkEdit[] {
  if (isNestedTooDeeply(markdown)) return [];
  const body = withoutFrontmatter(markdown);
  const offset = markdown.length - body.length;
  if (!markdown.endsWith(body)) return [];
  const edits = withinLimit(() => {
    const addresses: Span[] = [];
    const tree = fromMarkdown(body, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown(), noteAddresses(addresses)] });
    return findEdits(tree, addresses, from, to, moved);
  });
  return (edits?.value ?? []).map((edit) => ({ ...edit, start: offset + edit.start, end: offset + edit.end }));
}

export function applyLinks(markdown: string, edits: LinkEdit[]): string {
  return edits.toSorted((a, b) => b.start - a.start)
    .reduce((text, { start, end, text: address }) => text.slice(0, start) + address + text.slice(end), markdown);
}

/** The parser knows where each address is but leaves that out of its result, so it is noted on the way. */
function noteAddresses(found: Span[]): Extension {
  function note(this: CompileContext, token: Token): undefined {
    found.push({ start: token.start.offset, end: token.end.offset });
    this.buffer();
  }
  return { enter: { resourceDestinationString: note, definitionDestinationString: note } };
}

function findEdits(node: Nodes, addresses: Span[], from: string, to: string, moved: ReadonlyMap<string, string>): LinkEdit[] {
  const edits = "children" in node ? node.children.flatMap((child) => findEdits(child, addresses, from, to, moved)) : [];
  if (node.type !== "link" && node.type !== "image" && node.type !== "definition") return edits;
  const text = newAddress(node.url, from, to, moved);
  const start = node.position?.start.offset ?? 0;
  const end = node.position?.end.offset ?? 0;
  // A picture inside a link has an address too, but the link's own comes last.
  const address = addresses.filter((span) => span.start >= start && span.end <= end).at(-1);
  return text === null || !address ? edits : [...edits, { ...address, url: node.url, text }];
}

function newAddress(url: string, from: string, to: string, moved: ReadonlyMap<string, string>): string | null {
  const target = classifyLink(url, from);
  if (target.kind !== "local" || !url) return null;
  const path = moved.get(target.path) ?? target.path;
  const isRooted = url.trim().startsWith("/");
  if (path === target.path && (isRooted || posix.dirname(from) === posix.dirname(to))) return null;
  const suffix = /[?#].*$/.exec(url)?.[0] ?? "";
  const address = (isRooted ? `/${encodePath(path)}` : encodePath(posix.relative(posix.dirname(to), path))) + suffix;
  return address.replace(/[()]/g, (bracket) => (bracket === "(" ? "%28" : "%29")); // One without its pair would end the link.
}
