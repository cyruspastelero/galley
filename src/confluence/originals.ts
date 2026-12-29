import { createHash } from "node:crypto";
import type { AdfNode } from "./adf.js";
import type { ConvertedBlock } from "./to-markdown.js";

/** A top-level block of a page as Confluence has it, or several that became one in Markdown. */
export interface Original {
  nodes: AdfNode[];
  /** Hashes of the Markdown blocks it became. Empty for a block that does not show, such as an empty line. */
  prints: string[];
  /** What Markdown cannot hold, so what a rebuilt block would be missing. */
  lost: string[];
  /** False when the doc holds more than the page, such as the source of a diagram. */
  isWhole: boolean;
}
/** What Galley remembers about a page, so the parts nobody edits can go back unchanged. */
export interface Originals {
  format: 1;
  /** The title in Confluence, and the one the doc got. */
  title: { page: string; doc: string };
  /** What the files that the doc links to were, by full path: pages and pictures. For files that are gone later. */
  targets: Record<string, string>;
  blocks: Original[];
}

/** The id is a hash of the content, so a damaged or swapped file is noticed. */
export function pack(originals: Originals): { id: string; text: string } {
  const text = JSON.stringify(originals);
  return { id: idOf(text), text };
}

function idOf(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Null when the text is not what was saved under this id. */
export function unpack(id: string, text: string): Originals | null {
  if (idOf(text) !== id) return null;
  const data = JSON.parse(text) as Originals;
  return data.format === 1 ? data : null;
}

type Pair = Original & { blocks: number[]; last: number };

/** Adds blocks that do not show to the one before them. */
function absorbHidden(pairs: Pair[]): void {
  while (pairs.length > 1 && pairs.at(-1)?.prints.length === 0) {
    const hidden = pairs.pop() as Pair;
    pairs.at(-1)?.nodes.push(...hidden.nodes);
    pairs.at(-1)?.lost.push(...hidden.lost);
  }
}

/** Pairs each block of the page with the Markdown blocks on the same lines. A block that spans several keeps them together. */
export function pairUp(
  nodes: AdfNode[],
  converted: ConvertedBlock[],
  blocks: { line: number; end: number; print: string }[],
): (Original & { blocks: number[] })[] {
  const pairs: Pair[] = [];
  let next = 0;
  nodes.forEach((node, index) => {
    const { lines = null, lost = [] } = converted[index] ?? {};
    const pair = pairs.at(-1);
    if (pair && lines && lines.first <= pair.last) {
      absorbHidden(pairs);
      const pair = pairs.at(-1) as Pair;
      pair.nodes.push(node);
      pair.lost.push(...lost.filter((name) => !pair.lost.includes(name)));
      pair.last = Math.max(pair.last, lines.last);
    } else pairs.push({ nodes: [node], prints: [], lost: [...lost], isWhole: true, blocks: [], last: lines?.last ?? pair?.last ?? 0 });
    const current = pairs.at(-1);
    for (let block = blocks[next]; lines && current && block && block.line <= current.last; block = blocks[(next += 1)]) {
      current.prints.push(block.print);
      current.blocks.push(next);
      current.last = Math.max(current.last, block.end);
    }
  });
  return pairs.map(({ last: _, ...pair }) => pair);
}

const IDS = new Set(["localId", "macroId"]);

function mapIds(value: unknown, change: (id: unknown) => unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => mapIds(item, change));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, IDS.has(name) ? change(item) : mapIds(item, change)]));
}

/** The same for blocks that differ only in their ids. */
export function kindOf({ nodes }: Original): string {
  return JSON.stringify(mapIds(nodes, () => ""));
}

/** For a block the reader repeated. A comment belongs to one place, so it is not repeated. */
export function copyOf(nodes: AdfNode[]): AdfNode[] {
  const renewed = mapIds(nodes, (id) => (typeof id === "string" ? crypto.randomUUID() : { value: crypto.randomUUID() })) as AdfNode[];
  return renewed.map(withoutComments);
}

function withoutComments({ marks, content, ...node }: AdfNode): AdfNode {
  const kept = marks?.filter(({ type }) => type !== "annotation");
  return { ...node, ...(content ? { content: content.map(withoutComments) } : {}), ...(kept?.length ? { marks: kept } : {}) };
}

const isFile = ({ type, attrs }: AdfNode): boolean => /^media(Inline)?$/.test(type) && attrs?.["type"] !== "external";

export function hasFile(nodes: AdfNode[]): boolean {
  return nodes.some((node) => isFile(node) || hasFile(node.content ?? []));
}

/** Files and comments belong to one page, and mean nothing on another. */
export function belongsToPage(node: AdfNode): boolean {
  return isFile(node) || (node.marks ?? []).some(({ type }) => type === "annotation") || (node.content ?? []).some(belongsToPage);
}

export function textOf(nodes: AdfNode[]): string {
  return nodes
    .map(({ type, text, attrs, content }) => (type === "text" ? text ?? "" : content ? `${textOf(content)} ` : String(attrs?.["text"] ?? "")))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

const MOST_NAMED = 5;
const NAME_LENGTH = 60;

const REASONS = {
  changed: "was changed or replaced",
  unclear: "looks the same as another block, and Galley cannot tell which one you kept",
  hidden: "does not show in this doc, and the blocks beside it changed",
  "other-page": "belongs to the page it came from",
};
export type Loss = Pick<Original, "nodes" | "lost"> & { reason: keyof typeof REASONS };

/** One line for each block that would lose something, and what. */
export function describeLosses(losses: Loss[]): string[] {
  return losses.map(({ nodes, lost, reason }) => {
    const text = textOf(nodes);
    const name = text ? `"${text.length > NAME_LENGTH ? `${text.slice(0, NAME_LENGTH).trimEnd()}…` : text}"` : `The block with ${lost.join(", ")}`;
    return `${name} ${REASONS[reason]}. It would lose: ${lost.join(", ")}.`;
  });
}

/** A page can be replaced without its comments, so losing only those stops nothing. */
export const losesMoreThanComments = (line: string): boolean => !line.endsWith(" It would lose: inline comments.");

/** Short enough for a message. */
export function summarizeLosses(lines: string[]): string[] {
  const extra = lines.length - MOST_NAMED;
  return extra > 0 ? [...lines.slice(0, MOST_NAMED), `${extra} more ${extra === 1 ? "block" : "blocks"} would lose something too.`] : lines;
}
