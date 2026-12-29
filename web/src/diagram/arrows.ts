import type { FlowModel, FlowNodeStmt } from "@mermaid-js/diagram-flowchart/language";
import { asRead, decode, encode, splitLabel } from "./words";
import type { Arrow, Flow } from "./read";
import { replaceStatement, splice, type Splice } from "./text";

type EdgeRecord = FlowModel["edges"][number];
type Group = FlowNodeStmt[];

/** `A & B -->|x| C --> D`: groups of boxes with a link between each two. */
export interface Chain {
  groups: Group[];
  links: string[];
}

export function chainOf({ text }: Flow, chain: Arrow["chain"]): Chain {
  const nodes = chain.children.filter((child) => child.type === "Node");
  const ranges = new Map<number, string>();
  for (const child of chain.children) {
    if (child.type === "Edge") ranges.set(child.linkRange.start, text.slice(child.linkRange.start, child.linkRange.end));
  }
  const groups: Group[] = [[]];
  const links: string[] = [];
  const starts = [...ranges.keys()].sort((a, b) => a - b);
  for (const node of nodes) {
    if (links.length < starts.length && node.range.start > starts[links.length]!) {
      links.push(ranges.get(starts[links.length]!)!);
      groups.push([]);
    }
    groups.at(-1)!.push(node);
  }
  return { groups, links };
}

export const spanOf = ({ groups }: Chain) => ({ start: groups[0]![0]!.range.start, end: groups.at(-1)!.at(-1)!.range.end });

/** Writes a chain again in parts, each box in full the first time and by name after that. */
export function writeChains({ text }: Flow, { groups: whole }: Chain, chains: Chain[]): string[] {
  const written = new Set<FlowNodeStmt>();
  const write = (node: FlowNodeStmt) => {
    if (written.has(node)) return node.name;
    written.add(node);
    return text.slice(node.range.start, node.range.end);
  };
  const writeGroup = (group: Group, whole: Group | undefined) => {
    if (group !== whole || group.some((node) => written.has(node))) return group.map(write).join(" & ");
    group.forEach((node) => written.add(node));
    return text.slice(group[0]!.range.start, group.at(-1)!.range.end);
  };
  return chains.map(({ groups, links }) => groups.map((group, index) => writeGroup(group, whole.find((one) => one === group)) + (links[index] ?? "")).join(""));
}

const isBare = (node: FlowNodeStmt) => node.range.end - node.range.start === node.name.length;

/** A chain of one that only repeats a name says nothing, unless it is what puts the box there. */
export const saysNothing = ({ groups, links }: Chain) => !links.length && groups[0]!.every(isBare);

export interface LinkChange {
  words?: string;
  isDashed?: boolean;
}

const HEAD: Record<string, string> = { point: ">", cross: "x", circle: "o" };

function operator(type: string, stroke: string, length: number) {
  const head = HEAD[type.split("_").at(-1)!] ?? "";
  const tail = type.startsWith("double_") ? (head === ">" ? "<" : head) : "";
  if (stroke === "dotted") return `${tail}-${".".repeat(length)}-${head}`;
  return tail + (stroke === "thick" ? "=" : "-").repeat(length + (head ? 1 : 2)) + head;
}

/** What Mermaid will read for new words on an arrow whose label is now `raw`. */
export function relabel(raw: string, words: string, isMarkdown = false) {
  const { prefix } = splitLabel(raw);
  return prefix + encode(words, isMarkdown);
}

function unquote(raw: string) {
  const isMarkdown = /^"`[\s\S]*`"$/.test(raw);
  if (isMarkdown) return { inner: raw.slice(2, -2), isMarkdown };
  return { inner: /^"[\s\S]*"$/.test(raw) ? raw.slice(1, -1) : raw, isMarkdown };
}

const quote = (inner: string, isMarkdown: boolean) => (isMarkdown ? `"\`${inner}\`"` : `"${inner}"`);

/** One link's text with new words or another line, and otherwise as it was. `label` is its label as written. */
export function changeLink(link: string, edge: EdgeRecord, label: string | null, change: LinkChange) {
  const [, before = "", id = "", body = "", after = ""] = /^(\s*)([^\s@|"]+@)?([\s\S]*?)(\s*)$/.exec(link)!;
  const stroke = change.isDashed === undefined ? edge.stroke : change.isDashed ? "dotted" : "normal";
  const { inner, isMarkdown } = unquote(label ?? "");
  let next = label;
  if (change.words !== undefined) {
    const written = relabel(inner, change.words, isMarkdown);
    next = written.trim() ? quote(written, isMarkdown) : null;
  }
  const bar = label === null ? -1 : body.indexOf("|");
  const isPiped = bar >= 0 && bar < body.indexOf(label!);
  const line = label !== null && !isPiped ? "" : isPiped ? body.slice(0, bar) : body;
  const drawn = line && stroke === edge.stroke ? line : operator(edge.type, stroke, edge.length ?? 1) + (/\s*$/.exec(line)?.[0] ?? "");
  if (next !== null && !isPiped && /[|"]/.test(next) && next === label && !/^"/.test(next)) next = quote(encode(decode(asRead(inner)) ?? inner), false);
  return before + id + (next === null ? drawn.trimEnd() : `${drawn}|${next}|`) + after;
}

export type PairChange = { drop: true } | { reverse: true } | LinkChange;

const isLinkChange = (change: PairChange): change is LinkChange => !("drop" in change) && !("reverse" in change);

/** The text with one arrow changed. Arrows that share its line get lines of their own. `keepLone` keeps bare names left over. */
export function changeArrow(flow: Flow, { edge, chain }: Arrow, change: PairChange, keepLone = false): string | null {
  const record = flow.model.edges.find(({ id }) => id === edge.edgeId);
  if (!record) return null;
  const whole = chainOf(flow, chain);
  const at = whole.links.findIndex((_, index) => whole.groups[index]!.at(-1)!.range.end <= edge.linkRange.start && edge.linkRange.end <= whole.groups[index + 1]![0]!.range.start);
  const [sources, targets, link] = [whole.groups[at], whole.groups[at + 1], whole.links[at]];
  const from = sources?.find(({ name }) => name === edge.from);
  const to = targets?.find(({ name }) => name === edge.to);
  if (!sources || !targets || link === undefined || !from || !to) return null;

  const label = edge.label ? flow.text.slice(edge.label.range.start, edge.label.range.end) : null;
  const nextLink = isLinkChange(change) ? changeLink(link, record, label, change) : link;
  if (isLinkChange(change) && sources.length === 1 && targets.length === 1) {
    return splice(flow.text, [{ from: edge.linkRange.start, to: edge.linkRange.end, text: nextLink }]);
  }

  const hasBefore = at > 0;
  const hasAfter = at + 1 < whole.links.length;
  const otherTargets = targets.filter((node) => node !== to);
  const otherSources = sources.filter((node) => node !== from);
  const chains: Chain[] = [];
  if (hasBefore) chains.push({ groups: whole.groups.slice(0, at + 1), links: whole.links.slice(0, at) });
  if ("reverse" in change) chains.push({ groups: [[to], [from]], links: [link] });
  else if (!("drop" in change)) chains.push({ groups: [[from], [to]], links: [nextLink] });
  if (otherTargets.length) chains.push({ groups: [[from], otherTargets], links: [link] });
  if (otherSources.length) chains.push({ groups: [otherSources, targets], links: [link] });
  if (hasAfter) chains.push({ groups: whole.groups.slice(at + 1), links: whole.links.slice(at + 1) });
  if ("drop" in change) {
    const named = (node: FlowNodeStmt) => chains.some(({ groups }) => groups.flat().includes(node));
    for (const node of [to, from]) if (!named(node)) chains.unshift({ groups: [[node]], links: [] });
  }
  const statements = writeChains(flow, whole, chains.filter((part) => keepLone || !saysNothing(part)));
  return splice(flow.text, [replaceStatement(flow.text, spanOf(whole), statements)]);
}

/** Takes boxes out of every line that names them. */
export function dropNames(flow: Flow, names: Set<string>, keepLone: boolean): string {
  const { text } = flow;
  const changes: Splice[] = [];
  for (const statement of flow.statements) {
    if (statement.type === "Chain") {
      const whole = chainOf(flow, statement);
      if (!whole.groups.flat().some(({ name }) => names.has(name))) continue;
      const parts = without(whole, names).filter((part) => keepLone || !saysNothing(part));
      changes.push(replaceStatement(text, spanOf(whole), writeChains(flow, whole, parts)));
      continue;
    }
    if (!("refs" in statement) || !statement.refs.some((ref) => names.has(ref))) continue;
    if (statement.type === "Style" || statement.type === "Click") changes.push(replaceStatement(text, statement.range, []));
    if (statement.type === "Class") changes.push(dropFromClass(text, statement.range, (name) => names.has(name)));
  }
  return splice(text, changes);
}

function without({ groups, links }: Chain, names: Set<string>): Chain[] {
  const parts: Chain[] = [];
  let part: Chain | null = null;
  groups.forEach((group, index) => {
    const rest = group.filter(({ name }) => !names.has(name));
    const kept = rest.length === group.length ? group : rest;
    if (!rest.length) {
      part = null;
      return;
    }
    if (part) {
      part.links.push(links[index - 1]!);
      part.groups.push(kept);
    } else {
      part = { groups: [kept], links: [] };
      parts.push(part);
    }
  });
  return parts;
}

/** `class A,B key` without some of its boxes. */
export function dropFromClass(text: string, range: { start: number; end: number }, isGone: (name: string) => boolean): Splice {
  const [whole, head = "", list = "", tail = ""] = /^(class[ \t]+)(\S+)([\s\S]*)$/.exec(text.slice(range.start, range.end)) ?? [];
  if (whole === undefined) return { from: range.start, to: range.start, text: "" };
  const names = list.split(",").filter((name) => !isGone(name.trim()));
  return replaceStatement(text, range, names.length ? [head + names.join(",") + tail] : []);
}
