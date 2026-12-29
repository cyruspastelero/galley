import type { AdfNode } from "./adf.js";
import { macroSettings, splitEnds } from "./to-markdown.js";

/** Looks only: column widths, ids and similar. Losing one does not change what the page says. */
const COSMETIC = new Set(["localId", "layout", "width", "widthType", "colwidth", "displayMode", "style", "uniqueId", "wrap", "hideLineNumbers"]);
const DEFAULTS: Record<string, unknown> = { colspan: 1, rowspan: 1, order: 1, isNumberColumnEnabled: false, language: "" };
const PICTURES = new Set(["media", "mediaInline"]);

/** `canonical` lets two spellings of one address count as the same link. */
export function saysTheSame(a: AdfNode[], b: AdfNode[], canonical: Canonical): boolean {
  return JSON.stringify(simplifyAll(a, canonical)) === JSON.stringify(simplifyAll(b, canonical));
}

type Canonical = (href: string) => string;
type Attrs = Record<string, unknown>;

function simplifyAll(nodes: AdfNode[], canonical: Canonical, inCode = false): AdfNode[] {
  const simple = nodes.flatMap((node) => splitSpaces(simplify(node, canonical, inCode))).filter((node) => !isEmpty(node));
  const merged: AdfNode[] = [];
  for (const node of simple) {
    const last = merged.at(-1);
    if (last?.type === "text" && node.type === "text" && JSON.stringify(last.marks) === JSON.stringify(node.marks)) {
      merged[merged.length - 1] = { ...last, text: `${last.text}${node.text}` };
    } else if (last?.type === "decisionList" && node.type === "decisionList") {
      merged[merged.length - 1] = { ...last, content: [...(last.content ?? []), ...(node.content ?? [])] };
    } else merged.push(node);
  }
  return merged;
}

/** Bold on a space at the edge of a word does not show, and Markdown cannot write it. */
function splitSpaces(node: AdfNode): AdfNode[] {
  const marks = node.marks?.filter(({ type }) => type !== "strong" && type !== "em") ?? [];
  if (node.type !== "text" || marks.length === (node.marks?.length ?? 0)) return [node];
  const [before, middle, after] = splitEnds(node.text ?? "");
  const space = (text: string): AdfNode => ({ type: "text", ...(marks.length ? { marks } : {}), text });
  return [space(before), { ...node, text: middle }, space(after)];
}

function isEmpty(node: AdfNode): boolean {
  return node.type === "text" ? !node.text : node.type === "paragraph" && !node.content?.length && !node.marks?.length;
}

function simplify(node: AdfNode, canonical: Canonical, inCode = false): AdfNode {
  if (node.type === "emoji") return simplify({ ...node, type: "text", text: String(node.attrs?.["text"] || node.attrs?.["shortName"] || ""), attrs: {} }, canonical);
  if (node.type === "inlineCard" && typeof node.attrs?.["url"] === "string") {
    const { url } = node.attrs;
    return simplify({ type: "text", text: url, marks: [{ type: "link", attrs: { href: url } }] }, canonical);
  }
  if (node.type === "blockCard" && typeof node.attrs?.["url"] === "string" && !node.attrs["datasource"]) {
    return simplify({ type: "paragraph", content: [{ type: "inlineCard", attrs: { url: node.attrs["url"] } }] }, canonical);
  }
  if (PICTURES.has(node.type) && node.attrs?.["type"] !== "external") return { type: node.type, ...(node.marks?.length ? { marks: node.marks } : {}) };
  const marks = (node.marks ?? []).flatMap((mark) => simplifyMark(mark, node.text ?? "", canonical)).sort((a, b) => a.type.localeCompare(b.type));
  const attrs = simplifyAttrs(node);
  const children = simplifyAll(node.content ?? [], canonical, node.type === "codeBlock");
  const content = node.type === "codeBlock" ? children : trimEnds(children);
  const isProse = node.type === "text" && !inCode && !marks.some(({ type }) => type === "code");
  return {
    type: node.type,
    ...(Object.keys(attrs).length ? { attrs } : {}),
    ...(marks.length ? { marks } : {}),
    ...(node.text === undefined ? {} : { text: isProse ? node.text.replace(/\s+/g, (space) => (space.includes("\n") ? " " : space)) : node.text }),
    ...(content.length ? { content } : {}),
  };
}

function simplifyAttrs({ type, attrs = {} }: AdfNode): Attrs {
  if (type === "extension") return { type: attrs["extensionType"], key: attrs["extensionKey"], settings: macroSettings(attrs) };
  const kept = Object.entries(attrs).filter(
    ([name, value]) => !COSMETIC.has(name) && !name.startsWith("__") && value !== null && value !== undefined && value !== DEFAULTS[name],
  );
  const simple = Object.fromEntries(kept);
  // A date has no time of day, but its timestamp may.
  if (type === "date") return { day: Math.floor(Number(attrs["timestamp"]) / 86_400_000) };
  return Object.fromEntries(Object.entries(simple).sort(([a], [b]) => a.localeCompare(b)));
}

function simplifyMark(mark: { type: string; attrs?: Attrs }, text: string, canonical: Canonical): { type: string; attrs?: Attrs }[] {
  if (mark.type !== "link") return [mark];
  const href = String(mark.attrs?.["href"] ?? "");
  // An address written as plain text becomes a link by itself in both places.
  if (/^(https?|mailto):/i.test(href) && href.replace(/^mailto:/i, "") === text.trim()) return [];
  return [{ type: "link", attrs: { href: canonical(href) } }];
}

/** Spaces at the ends of a paragraph do not show. */
function trimEnds(nodes: AdfNode[]): AdfNode[] {
  return nodes
    .map((node, index) => {
      if (node.type !== "text" || node.marks?.some(({ type }) => type === "code")) return node;
      let text = node.text ?? "";
      if (index === 0) text = text.trimStart();
      if (index === nodes.length - 1) text = text.trimEnd();
      return { ...node, text };
    })
    .filter((node) => !isEmpty(node));
}
