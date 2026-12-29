import type { DrawioPage } from "./types.js";

/** A part of a Mermaid flowchart, as Galley's drawing engine reads it. */
interface TreeNode {
  type: string;
  children?: TreeNode[];
  [field: string]: unknown;
}
interface Item {
  id: string;
  words: string;
  /** For messages: the words, or something to find it by. */
  name: string;
}
interface Line {
  from: string;
  to: string;
  words: string;
  isOneWay: boolean;
}

export interface Comparison {
  /** No box or arrow is missing or new, and no arrow says something else. Shorter words are fine. */
  isSame: boolean;
  missingBoxes: string[];
  addedBoxes: string[];
  rewordedBoxes: string[];
  missingArrows: string[];
  addedArrows: string[];
  rewordedArrows: string[];
  /** Arrows of the original with an end that touches nothing. Only the picture can tell. */
  notCompared: string[];
}

/** What a redrawn flowchart leaves out of the original, and what it adds. Boxes are found again by words or by id. */
export function compareDiagrams(page: DrawioPage, tree: TreeNode, code: string): Comparison {
  const original = [
    ...page.boxes.filter(({ isHidden }) => !isHidden).map(({ id, words, shape }): Item => ({ id, words, name: words || `(${shape} without words)` })),
    ...page.groups.filter(({ isHidden, words }) => !isHidden && words).map(({ id, words }): Item => ({ id, words, name: `${words} (group)` })),
  ];
  const redrawn = readFlowchart(tree, code);
  const matches = match(original, redrawn.items);
  const originalOf = new Map([...matches].map(([before, after]) => [after, before]));
  const itemOf = new Map(redrawn.items.map((item) => [item.id, item]));
  const matched = (id: string): string => {
    const item = itemOf.get(id);
    return (item && originalOf.get(item)?.id) ?? `new ${id}`;
  };
  const names = new Map([...original, ...page.groups.map(({ id, words }) => ({ id, name: words || id }))].map(({ id, name }) => [id, name.replace(/ \(group\)$/, "")]));
  for (const item of redrawn.items) names.set(matched(item.id), names.get(matched(item.id)) ?? item.name.replace(/ \(group\)$/, ""));
  const describe = ({ from, to, words, isOneWay }: Line): string => `${names.get(from) ?? from} ${isOneWay ? "->" : "--"} ${names.get(to) ?? to}${words ? ` "${words}"` : ""}`;

  const visible = page.arrows.filter(({ isHidden }) => !isHidden).map((arrow) => ({ from: arrow.from ?? arrow.nearFrom ?? "", to: arrow.to ?? arrow.nearTo ?? "", words: arrow.words, isOneWay: arrow.heads === "end" }));
  const complete = visible.filter(({ from, to }) => from && to);
  const after = redrawn.lines.map((line) => ({ ...line, from: matched(line.from), to: matched(line.to) }));
  const missing: Line[] = [];
  const reworded: string[] = [];
  let isMeaningKept = true;
  // Arrows with the same words are paired first, so two between the same boxes are not mixed up.
  const waiting: Line[] = [];
  for (const line of complete) if (!take(after, line, true)) waiting.push(line);
  for (const line of waiting) {
    const found = take(after, line, false);
    if (!found) missing.push(line);
    else {
      reworded.push(`${describe(line)} now says ${found.words ? `"${found.words}"` : "nothing"}`);
      if (likeness(line.words, found.words) === 0) isMeaningKept = false;
    }
  }
  const taken = new Set(matches.values());
  const result = {
    missingBoxes: original.filter((item) => !matches.has(item)).map(({ name }) => name),
    addedBoxes: redrawn.items.filter((item) => !taken.has(item)).map(({ name }) => name),
    rewordedBoxes: [...matches].filter(([before, now]) => before.words && plain(before.words) !== plain(now.words)).map(([before, now]) => `"${before.words}" is now "${now.words}"`),
    missingArrows: missing.map(describe),
    addedArrows: after.map(describe),
    rewordedArrows: reworded,
    notCompared: visible.filter(({ from, to }) => !from || !to).map((line) => describe({ ...line, from: line.from || "(loose)", to: line.to || "(loose)" })),
  };
  const isSame = isMeaningKept && [result.missingBoxes, result.addedBoxes, result.missingArrows, result.addedArrows].every((list) => list.length === 0);
  return { isSame, ...result };
}

/** How many boxes two diagrams share. Tells which diagram of a doc was drawn from which page. */
export function sharedBoxes(page: DrawioPage, tree: TreeNode, code: string): number {
  return match(page.boxes.map(({ id, words }) => ({ id, words, name: words })), readFlowchart(tree, code).items).size;
}

function take(lines: Line[], wanted: Line, isExact: boolean): Line | null {
  const index = lines.findIndex(({ from, to, words }) => {
    const isJoined = (from === wanted.from && to === wanted.to) || (!wanted.isOneWay && from === wanted.to && to === wanted.from);
    return isJoined && (!isExact || plain(words) === plain(wanted.words));
  });
  return index === -1 ? null : lines.splice(index, 1)[0]!;
}

const wordsIn = (text: string): string[] => text.toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}]+/gu) ?? [];
const plain = (text: string): string => wordsIn(text).join(" ");

/** 1 when all words of the shorter text are in the other one. */
function likeness(first: string, second: string): number {
  const [a, b] = [new Set(wordsIn(first)), new Set(wordsIn(second))];
  if (!a.size || !b.size) return 0;
  return [...a].filter((word) => b.has(word)).length / Math.min(a.size, b.size);
}

/** Pairs boxes: the same words, then the same id, then most of the words. */
function match(before: readonly Item[], after: readonly Item[]): Map<Item, Item> {
  const pairs = new Map<Item, Item>();
  const left = new Set(after);
  const pair = (item: Item, other: Item | undefined): void => {
    if (!other) return;
    pairs.set(item, other);
    left.delete(other);
  };
  const waiting = (): Item[] => before.filter((item) => !pairs.has(item));
  const byWords = new Map<string, Item[]>();
  for (const item of after) byWords.set(plain(item.words), [...(byWords.get(plain(item.words)) ?? []), item]);
  for (const item of before) {
    const same = plain(item.words) ? (byWords.get(plain(item.words)) ?? []).filter((other) => left.has(other)) : [];
    pair(item, same.find(({ id }) => id === item.id) ?? same[0]);
  }
  const byId = new Map(after.map((item) => [item.id, item]));
  for (const item of waiting()) {
    const other = byId.get(item.id);
    if (other && left.has(other)) pair(item, other);
  }
  const close = waiting().flatMap((item) => [...left].map((other) => ({ item, other, score: likeness(item.words, other.words) })));
  for (const { item, other } of close.filter(({ score }) => score > 0.5).sort((a, b) => b.score - a.score)) if (!pairs.has(item) && left.has(other)) pair(item, other);
  return pairs;
}

function readFlowchart(tree: TreeNode, code: string): { items: Item[]; lines: Line[] } {
  const labels = new Map<string, string>();
  const groups = new Map<string, string>();
  const lines: Line[] = [];
  const visit = (node: TreeNode): void => {
    const name = String(node["name"] ?? "");
    if (node.type === "Subgraph") groups.set(name, textOf(node["title"]) || name);
    if (node.type === "Node") {
      const label = textOf(node["label"]) || labelInData(node["dataRange"], code);
      if (label || !labels.has(name)) labels.set(name, label || labels.get(name) || "");
    }
    if (node.type === "Edge") lines.push({ from: String(node["from"]), to: String(node["to"]), words: textOf(node["label"]), isOneWay: true });
    node.children?.forEach(visit);
  };
  visit(tree);
  const items = [...labels].filter(([id]) => !groups.has(id)).map(([id, label]): Item => ({ id, words: label || id, name: label || id }));
  return { items: [...items, ...[...groups].map(([id, words]): Item => ({ id, words, name: `${words} (group)` }))], lines };
}

function textOf(label: unknown): string {
  const text = typeof label === "object" && label !== null && "text" in label ? label.text : "";
  return typeof text === "string" ? cleaned(text) : "";
}

/** `@{ shape: doc, label: "Invoice" }` is only in the source. */
function labelInData(range: unknown, code: string): string {
  if (typeof range !== "object" || range === null || !("start" in range) || !("end" in range)) return "";
  const [, inQuotes, bare] = /\blabel\s*:\s*(?:"([^"]*)"|([^,}\n]*))/.exec(code.slice(Number(range.start), Number(range.end))) ?? [];
  return cleaned(inQuotes ?? bare ?? "");
}

const CHARACTERS: Record<string, string> = { quot: '"', amp: "&", lt: "<", gt: ">", nbsp: " " };

function cleaned(text: string): string {
  return text
    .replace(/<[^<>]*>/g, " ")
    .replace(/\bsketch:[\w-]+/g, " ")
    .replace(/\*\*|`/g, "")
    .replace(/[#&](?:#?(\d{1,7})|([a-z]+));/g, (whole, code: string, name: string) => (code ? (Number(code) <= 0x10ffff ? String.fromCodePoint(Number(code)) : "") : (CHARACTERS[name] ?? whole)))
    .replace(/\s+/g, " ")
    .trim();
}
