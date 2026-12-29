import { createHash } from "node:crypto";
import type { BlockContent, Blockquote, Definition, DefinitionContent, Html, PhrasingContent, Root, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { toString } from "mdast-util-to-string";
import { gfm } from "micromark-extension-gfm";
import { splitFrontmatter } from "./frontmatter.js";
import { isNestedTooDeeply, isTreeTooDeep } from "./nesting.js";

export type PanelKind = "info" | "success" | "note" | "warning" | "error";

export interface Panel {
  type: "panel";
  kind: PanelKind;
  children: FlowNode[];
}
export interface Decision {
  type: "decision";
  children: FlowNode[];
}
export interface Expand {
  type: "expand";
  title: string;
  children: FlowNode[];
}
export interface Columns {
  type: "columns";
  columns: FlowNode[][];
}
/** Standard Markdown blocks plus the ones Galley recognises on top. */
export type FlowNode = RootContent | BlockContent | DefinitionContent | Panel | Decision | Expand | Columns;

export interface SourceBlock {
  node: FlowNode;
  key: string;
  line: number;
  /** Line it ends on. */
  end: number;
  source: string;
}

export interface ParsedDoc {
  frontmatter: Record<string, unknown>;
  /** What the reader should know about the file as a whole, such as frontmatter that is not valid. */
  problems: string[];
  /** False when the doc is too much to format, and is one block of plain text instead. */
  isFormatted: boolean;
  blocks: SourceBlock[];
  references: References;
  title: string | null;
}

/** Link targets and footnotes that text anywhere in the document may refer to. */
export interface References {
  definitions: Map<string, Definition>;
  footnotes: Set<string>;
}

const PANEL_KINDS: Record<string, PanelKind> = {
  NOTE: "info",
  TIP: "success",
  IMPORTANT: "note",
  WARNING: "warning",
  CAUTION: "error",
};
const ALERT = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION|DECISION)\][ \t]*(?:\n|$)/i;
const DETAILS_OPEN = /^\s*<details(?:\s[^>]*)?>\s*(?:<summary(?:\s[^>]*)?>([\s\S]*?)<\/summary>)?/i;
const DETAILS_CLOSE = /<\/details>\s*$/i;

export function toTree(markdown: string): Root {
  return fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
}

export function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

export function parseDoc(markdown: string): ParsedDoc {
  const { data, error, body } = splitFrontmatter(markdown);
  const problems = error === null ? [] : [`The frontmatter is not valid YAML: ${error}`];
  const metaTitle = typeof data["title"] === "string" ? data["title"].trim() : "";
  const references: References = { definitions: new Map(), footnotes: new Set() };
  const tree = parseTree(body);
  if (tree === null) {
    const node: FlowNode = { type: "code", value: body };
    problems.push("This doc is nested too deeply to format, so it is shown as plain text.");
    return { frontmatter: data, problems, isFormatted: false, references, blocks: [wholeText(node, body)], title: metaTitle || null };
  }
  collectReferences(tree, references);
  const heading = tree.children.find((node) => node.type === "heading" && node.depth === 1);
  return {
    frontmatter: data,
    problems,
    isFormatted: true,
    references,
    blocks: toSourceBlocks(tree.children, body, references),
    title: metaTitle || (heading ? toString(heading, { includeHtml: false }) : "") || null,
  };
}

/** The whole file as one block of text, for a doc that cannot be formatted. */
export function plainDoc(markdown: string, problem: string): ParsedDoc {
  const node: FlowNode = { type: "code", value: markdown };
  const references: References = { definitions: new Map(), footnotes: new Set() };
  return { frontmatter: {}, problems: [problem], isFormatted: false, references, blocks: [wholeText(node, markdown)], title: null };
}

function wholeText(node: FlowNode, source: string): SourceBlock {
  return { node, key: hashText(source), line: 1, end: source.split("\n").length, source };
}

/** Null when the document is nested beyond what can be parsed or drawn. */
function parseTree(markdown: string): Root | null {
  if (isNestedTooDeeply(markdown)) return null;
  try {
    const tree = toTree(markdown);
    return isTreeTooDeep(tree) ? null : tree;
  } catch (error: unknown) {
    if (error instanceof RangeError) return null; // The parser ran out of stack.
    throw error;
  }
}

function collectReferences(node: Root | FlowNode, found: References): void {
  if (node.type === "definition") {
    if (!found.definitions.has(node.identifier)) found.definitions.set(node.identifier, node);
    return;
  }
  if (node.type === "footnoteDefinition") found.footnotes.add(node.identifier);
  if ("children" in node) for (const child of node.children) collectReferences(child as FlowNode, found);
}

/** Groups top-level nodes into blocks. A `<details>` run spans several nodes but is one block. */
function toSourceBlocks(nodes: RootContent[], markdown: string, references: References): SourceBlock[] {
  const seen = new Map<string, number>();
  return groupBlocks(nodes, references, true)
    .filter(({ node }) => node.type !== "definition")
    .map(({ node, first, last }) => {
      const source = markdown.slice(first.position?.start.offset ?? 0, last.position?.end.offset ?? 0);
      const hash = hashText(source);
      const count = seen.get(hash) ?? 0;
      seen.set(hash, count + 1);
      const line = first.position?.start.line ?? 1;
      return { node, key: count === 0 ? hash : `${hash}-${count}`, line, end: last.position?.end.line ?? line, source };
    });
}

interface Group {
  node: FlowNode;
  first: FlowNode & { position?: Root["position"] };
  last: FlowNode & { position?: Root["position"] };
}

/** Confluence allows columns only at the top level of a page. */
function groupBlocks(nodes: FlowNode[], references: References, isTopLevel: boolean): Group[] {
  const groups: Group[] = [];
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index] as FlowNode;
    const layout = isTopLevel ? findColumns(nodes, index) : null;
    if (layout) {
      const columns = layout.parts.map((part) => recogniseAll(part, references));
      groups.push({ node: { type: "columns", columns }, first: node, last: nodes[layout.end] as FlowNode });
      index = layout.end;
      continue;
    }
    const end = node.type === "html" ? findDetailsEnd(nodes, index) : -1;
    if (end === -1) {
      groups.push({ node: recognise(node, references), first: node, last: node });
      continue;
    }
    groups.push({ node: buildExpand(nodes.slice(index, end + 1), references), first: node, last: nodes[end] as FlowNode });
    index = end;
  }
  return groups;
}

/** The word in a paragraph that holds nothing but `{word}`. */
export function markerIn(node: FlowNode): string | null {
  const only = node.type === "paragraph" && node.children.length === 1 ? node.children[0] : undefined;
  return only?.type === "text" ? (/^\{(\/?[a-z]+)\}$/i.exec(only.value.trim())?.[1]?.toLowerCase() ?? null) : null;
}

/** `{kept:jira macro}` stands for a part of a Confluence page that Markdown cannot show. */
export const KEPT_TOKEN = /\{kept:([^{}\n]+)\}/i;

/** The name in a paragraph that holds nothing but `{kept:name}`. */
export function keptIn(node: FlowNode): string | null {
  const only = node.type === "paragraph" && node.children.length === 1 ? node.children[0] : undefined;
  const match = only?.type === "text" ? KEPT_TOKEN.exec(only.value.trim()) : null;
  return match && match[0] === match.input ? (match[1]?.trim() ?? null) : null;
}

const MOST_LAYOUT_COLUMNS = 3;

/** The blocks between `{columns}` and `{/columns}`, split at each `{column}`. Null unless that makes a layout Confluence has. */
function findColumns(nodes: FlowNode[], start: number): { parts: FlowNode[][]; end: number } | null {
  if (markerIn(nodes[start] as FlowNode) !== "columns") return null;
  const parts: FlowNode[][] = [[]];
  for (let index = start + 1; index < nodes.length; index += 1) {
    const node = nodes[index] as FlowNode;
    const marker = markerIn(node);
    if (marker === "columns") return null;
    if (marker === "/columns") return parts.length > 1 && parts.length <= MOST_LAYOUT_COLUMNS ? { parts, end: index } : null;
    if (marker === "column") parts.push([]);
    else parts.at(-1)?.push(node);
  }
  return null;
}

function countMatches(text: string, pattern: RegExp): number {
  return text.match(pattern)?.length ?? 0;
}

/** Index of the node that closes the `<details>` opened at `start`, or -1 when it is not one or never closes. */
function findDetailsEnd(nodes: FlowNode[], start: number): number {
  if (!DETAILS_OPEN.test((nodes[start] as Html).value)) return -1;
  let depth = 0;
  for (let index = start; index < nodes.length; index += 1) {
    const node = nodes[index] as FlowNode;
    if (node.type !== "html") continue;
    depth += countMatches(node.value, /<details[\s>]/gi) - countMatches(node.value, /<\/details>/gi);
    if (depth <= 0) return DETAILS_CLOSE.test(node.value) ? index : -1;
  }
  return -1;
}

function buildExpand(run: FlowNode[], references: References): Expand {
  const opening = (run[0] as Html).value;
  const match = DETAILS_OPEN.exec(opening);
  const title = (match?.[1] ?? "").replace(/<[^<>]*>/g, "").replace(/\s+/g, " ").trim() || "Details";
  const afterSummary = opening.slice(match?.[0].length ?? 0);
  if (run.length === 1) {
    return { type: "expand", title, children: parseInner(afterSummary.replace(DETAILS_CLOSE, ""), references) };
  }
  const beforeClose = (run[run.length - 1] as Html).value.replace(DETAILS_CLOSE, "");
  return {
    type: "expand",
    title,
    children: [...parseInner(afterSummary, references), ...recogniseAll(run.slice(1, -1), references), ...parseInner(beforeClose, references)],
  };
}

const STAND_IN_END = "galley-stand-ins-end";

/** Parses text from inside a tag. Stand-ins for the outer references make `[text][id]` and `[^1]` parse as they would outside. */
function parseInner(markdown: string, references: References): FlowNode[] {
  if (!markdown.trim()) return [];
  collectReferences(toTree(markdown.trim()), references);
  const footnotes = [...references.footnotes].map((id) => `[^${id}]: x`);
  const definitions = [...references.definitions.keys(), STAND_IN_END].map((id) => `[${id}]: <x>`);
  const { children } = toTree([...footnotes, ...definitions, markdown.trim()].join("\n\n"));
  const end = children.findIndex((node) => node.type === "definition" && node.identifier === STAND_IN_END);
  return recogniseAll(children.slice(end + 1), references);
}

export function recogniseAll(nodes: FlowNode[], references: References): FlowNode[] {
  return groupBlocks(nodes, references, false).map((group) => group.node);
}

function recognise(node: FlowNode, references: References): FlowNode {
  return node.type === "blockquote" ? recogniseAlert(node, references) : node;
}

function recogniseAlert(quote: Blockquote, references: References): FlowNode {
  const [first, ...rest] = quote.children;
  const lead = first?.type === "paragraph" ? first.children[0] : undefined;
  if (first?.type !== "paragraph" || lead?.type !== "text") return quote;
  const match = ALERT.exec(lead.value);
  if (!match) return quote;
  const remaining = lead.value.slice(match[0].length);
  const inline: PhrasingContent[] = [...(remaining ? [{ ...lead, value: remaining }] : []), ...first.children.slice(1)];
  if (inline[0]?.type === "break") inline.shift();
  const children = recogniseAll([...(inline.length ? [{ ...first, children: inline }] : []), ...rest], references);
  const label = (match[1] ?? "").toUpperCase();
  return label === "DECISION" ? { type: "decision", children } : { type: "panel", kind: PANEL_KINDS[label] ?? "info", children };
}
