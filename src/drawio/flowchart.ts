import type { Arrow } from "./types.js";

/** A part of a Mermaid flowchart, as Galley's drawing engine reads it. */
export interface TreeNode {
  type: string;
  children?: TreeNode[];
  [field: string]: unknown;
}
export interface FlowItem {
  id: string;
  /** What is shown: its label, or else its name. */
  words: string;
  isGroup: boolean;
}
export interface FlowLine {
  from: string;
  to: string;
  words: string;
  line: Arrow["line"] | "thick" | "unknown";
  heads: Arrow["heads"] | "cross or circle" | "unknown";
}
export interface Flowchart {
  items: FlowItem[];
  /** The group of a box or group, by name. */
  groupOf: ReadonlyMap<string, string>;
  /** Without links that cannot be seen. */
  lines: FlowLine[];
  /** What makes it unclear what the diagram shows. */
  problems: string[];
}

/** What a Mermaid flowchart shows. `code` is needed for what the tree leaves out. */
export function readFlowchart(tree: TreeNode, code: string): Flowchart {
  const labels = new Map<string, string>();
  const groups = new Map<string, string>();
  const groupOf = new Map<string, string>();
  const lines: FlowLine[] = [];
  const linkNames = new Set<string>();
  const problems = new Set<string>();

  const isIn = (inner: string, outer: string): boolean => {
    for (let name: string | undefined = inner; name !== undefined; name = groupOf.get(name)) if (name === outer) return true;
    return false;
  };
  const put = (name: string, group: string): void => {
    if (isIn(name, group)) return;
    if (groupOf.has(name) || isIn(group, name)) problems.add(`The new diagram has "${name}" in two groups`);
    else groupOf.set(name, group);
  };
  /** Returns the names that it mentions. */
  const visit = (node: TreeNode): string[] => {
    const name = String(node["name"] ?? "");
    if (node.type === "Node") {
      const label = textOf(node["label"]) || labelInData(sourceOf(node["dataRange"], code));
      if (label || !labels.has(name)) labels.set(name, label);
      return [name];
    }
    if (node.type === "Edge") {
      linkNames.add(String(node["edgeId"] ?? ""));
      const line = { from: String(node["from"]), to: String(node["to"]), words: textOf(node["label"]), ...readLink(sourceOf(node["linkRange"], code)) };
      if (line.isSeen || line.words) lines.push({ from: line.from, to: line.to, words: line.words, line: line.line, heads: line.heads });
    }
    const inside = (node.children ?? []).flatMap(visit);
    if (node.type !== "Subgraph") return inside;
    if (groups.has(name)) problems.add(`The new diagram has two groups named "${name}"`);
    groups.set(name, textOf(node["title"]) || name);
    for (const item of inside) if (item !== name) put(item, name);
    return [name];
  };
  visit(tree);
  if (/\b(?:(?:display|visibility|opacity|stroke-dasharray|stroke-width|font-size)\s*:|(?:stroke|color)\s*:\s*(?:none|transparent))/i.test(code)) problems.add("The new diagram has a style that can hide or dash a part");
  // `e1@{ animate: true }` is about a link, and reads like a box.
  const boxes = [...labels].filter(([id]) => !groups.has(id) && !linkNames.has(id));
  return {
    items: [...boxes.map(([id, label]) => ({ id, words: label || id, isGroup: false })), ...[...groups].map(([id, words]) => ({ id, words, isGroup: true }))],
    groupOf,
    lines,
    problems: [...problems],
  };
}

/** `-->`, `<-.->`, `== words ==>` and so on. The label is known already. */
function readLink(source: string): Pick<FlowLine, "line" | "heads"> & { isSeen: boolean } {
  const link = source.trim().replace(/^[^\s@|]+@/, "").replace(/\|[^]*\|$/, "").trim();
  if (/^~{3,}$/.test(link)) return { line: "unknown", heads: "unknown", isSeen: false };
  const start = /^([<xo]?)(--|==|-\.)/.exec(link);
  const end = /(-|=|\.-)([>xo]?)$/.exec(link);
  if (!start || !end) return { line: "unknown", heads: "unknown", isSeen: true };
  const [first, last] = [start[1]!, end[2]!];
  const heads = /[xo]/.test(first + last) ? "cross or circle" : first && last ? "both" : last ? "end" : first ? "unknown" : "none";
  return { line: start[2] === "--" ? "solid" : start[2] === "==" ? "thick" : "dashed", heads, isSeen: true };
}

function sourceOf(range: unknown, code: string): string {
  if (typeof range !== "object" || range === null || !("start" in range) || !("end" in range)) return "";
  return code.slice(Number(range.start), Number(range.end));
}

function textOf(label: unknown): string {
  const text = typeof label === "object" && label !== null && "text" in label ? label.text : "";
  return typeof text === "string" ? cleaned(text) : "";
}

/** `@{ shape: doc, label: "Invoice" }` is only in the source. */
function labelInData(data: string): string {
  const [, inQuotes, bare] = /\blabel\s*:\s*(?:"([^"]*)"|([^,}\n]*))/.exec(data) ?? [];
  return cleaned(inQuotes ?? bare ?? "");
}

const CHARACTERS: Record<string, string> = { quot: '"', amp: "&", lt: "<", gt: ">", nbsp: " " };
/** Only these are formatting. Anything else between angle brackets is a part of the words. */
const FORMATTING = /<\/?(?:br|b|i|u|em|strong|span|div|p|small|font|code|center)(?:\s[^<>]*)?\/?>/gi;

function cleaned(text: string): string {
  return text
    .replace(FORMATTING, " ")
    .replace(/\bsketch:[\w-]+/g, " ")
    .replace(/\*\*|`/g, "")
    .replace(/[#&](?:#?(\d{1,7})|([a-z]+));/g, (whole, number: string, name: string) => (number ? (Number(number) <= 0x10ffff ? String.fromCodePoint(Number(number)) : whole) : (CHARACTERS[name] ?? whole)))
    .replace(/\s+/g, " ")
    .trim();
}
