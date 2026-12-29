import { type Flowchart, type FlowItem, type FlowLine, readFlowchart, type TreeNode } from "./flowchart.js";
import { placesIn } from "./twins.js";
import type { DrawioPage } from "./types.js";
import { isShortened, keyOf, likeness, sameWords } from "./words.js";

export interface Comparison {
  /**
   * True only when every box, group, arrow and word was compared and found again. Null when nothing differs, but something
   * could not be compared: `notCompared` says what. Shapes, colours, links and layers are never compared.
   */
  isSame: boolean | null;
  missingBoxes: string[];
  addedBoxes: string[];
  rewordedBoxes: string[];
  /** Boxes and groups that are in another group. */
  movedBoxes: string[];
  missingArrows: string[];
  addedArrows: string[];
  rewordedArrows: string[];
  /** Arrows with another line, or with an arrowhead more or less. */
  changedArrows: string[];
  /** Words left out that say nothing, such as "the". Not a difference. */
  shortened: string[];
  notCompared: string[];
}

interface Item {
  id: string;
  words: string;
  /** For messages: the words, or something to find it by. */
  name: string;
  /** Words that Galley's draft gives something without any. */
  stand?: string;
  /** Why it may be missing. The reader gets to know. */
  excuse?: string;
  /** Only its words can be found again. */
  isText?: true;
}
interface Line extends Pick<FlowLine, "from" | "to" | "words" | "line" | "heads"> {
  excuse?: string;
}

/** What a redrawn flowchart leaves out of the original, and what it changes or adds. When in doubt, it never says "the same". */
export function compareDiagrams(page: DrawioPage, tree: TreeNode, code: string): Comparison {
  const original = itemsOf(page);
  const redrawn = readFlowchart(tree, code);
  const matches = match(original, redrawn.items, isInPlace(page, original, redrawn));
  const originalOf = new Map([...matches].map(([before, now]) => [now.id, before]));
  const left = original.filter((item) => !matches.has(item));
  const added = redrawn.items.filter(({ id }) => !originalOf.has(id));

  const rewordedBoxes: string[] = [];
  const shortened: string[] = [];
  for (const [before, now] of matches) {
    if (before.words ? sameWords(before.words, now.words) : [before.id, before.stand ?? before.id].some((words) => sameWords(words, now.words))) continue;
    (isShortened(before.words, now.words) ? shortened : rewordedBoxes).push(`"${before.words || before.name}" is now "${now.words}"`);
  }
  // An id of the original never has a space.
  const matched = (id: string): string => originalOf.get(id)?.id ?? `new ${id}`;
  const names = new Map([...original.map(({ id, name }) => [id, name] as const), ...added.map((item) => [`new ${item.id}`, nameOf(item)] as const)].map(([id, name]) => [id, name.replace(/ \(group\)$/, "")]));
  const arrows = compareArrows(page, redrawn.lines.map((line) => ({ ...line, from: matched(line.from), to: matched(line.to) })), names);

  const result = {
    missingBoxes: left.filter(({ excuse }) => !excuse).map(({ name }) => name),
    addedBoxes: added.map(nameOf),
    rewordedBoxes,
    movedBoxes: movedOf(page, matches, originalOf, redrawn.groupOf),
    ...arrows,
    shortened: [...shortened, ...arrows.shortened],
    notCompared: [...left.flatMap(({ name, excuse }) => (excuse ? [`${name}: ${excuse}`] : [])), ...arrows.notCompared, ...redrawn.problems, ...page.problems],
  };
  const { shortened: _harmless, notCompared, ...differences } = result;
  const isDifferent = Object.values(differences).some((list) => list.length > 0);
  return { isSame: isDifferent ? false : notCompared.length ? null : true, ...result };
}

/** How many boxes two diagrams share. Tells which diagram of a doc was drawn from which page. */
export function sharedBoxes(page: DrawioPage, tree: TreeNode, code: string): number {
  return match(page.boxes.map(({ id, words }) => ({ id, words, name: words })), readFlowchart(tree, code).items).size;
}

const HIDDEN = "hidden in the original, or in a collapsed group";

/** Everything with words, and everything an arrow leads to. What can be seen comes first. */
function itemsOf(page: DrawioPage): Item[] {
  const used = new Set(page.arrows.flatMap(({ from, to, nearFrom, nearTo }) => [from ?? nearFrom, to ?? nearTo]));
  const items = [
    ...page.boxes.map(({ id, words, shape, isHidden }): Item => ({ id, words, name: words || `(${shape} without words)`, stand: shape, ...(isHidden ? { excuse: HIDDEN } : {}) })),
    ...page.groups
      .filter(({ id, words, isUnseen }) => words || used.has(id) || !isUnseen)
      .map(({ id, words, isHidden }): Item => ({ id, words, name: `${words || id} (group)`, ...(isHidden ? { excuse: HIDDEN } : !words && !used.has(id) ? { excuse: "a frame without words" } : {}) })),
    ...page.texts.map(({ words }, index): Item => ({ id: `text ${index}`, words, name: `"${words}"`, isText: true, excuse: "loose text, which belongs to no box" })),
  ];
  return items.sort((a, b) => Number(Boolean(a.excuse)) - Number(Boolean(b.excuse)));
}

const nameOf = ({ words, isGroup }: FlowItem): string => (isGroup ? `${words} (group)` : words);

type InPlace = (item: Item, other: FlowItem) => boolean;

/** Whether two boxes with the same words also have the same things around them. */
function isInPlace(page: DrawioPage, original: readonly Item[], { items, groupOf, lines }: Flowchart): InPlace {
  const words = new Map(original.map((item) => [item.id, item.words]));
  const arrows = page.arrows.map((arrow) => ({ ...arrow, from: arrow.from ?? arrow.nearFrom ?? "", to: arrow.to ?? arrow.nearTo ?? "" }));
  const [before, after] = placesIn([
    { words, groupOf: holderIn(page, words), lines: arrows },
    { words: new Map(items.map((item) => [item.id, item.words])), groupOf: (id) => groupOf.get(id) ?? null, lines },
  ]);
  return (item, other) => before.get(item.id) === after.get(other.id);
}

/** The nearest group around something, of those that are `known`. */
function holderIn(page: DrawioPage, known: { has(id: string): boolean }): (id: string) => string | null {
  const holders = new Map([...page.boxes, ...page.groups].map(({ id, group }) => [id, group]));
  return (id) => {
    let group = holders.get(id) ?? null;
    while (group !== null && !known.has(group)) group = holders.get(group) ?? null;
    return group;
  };
}

/** Pairs what is most likely the same thing: equal words, then the same id, then most of the words. */
function match(before: readonly Item[], after: readonly FlowItem[], isPlaced: InPlace = () => false): Map<Item, FlowItem> {
  const pairs = new Map<Item, FlowItem>();
  const left = new Set(after);
  const pair = (item: Item, other: FlowItem | undefined): void => {
    if (!other || pairs.has(item) || !left.has(other)) return;
    pairs.set(item, other);
    left.delete(other);
  };
  const byWords = new Map<string, FlowItem[]>();
  for (const item of after) byWords.set(keyOf(item.words), [...(byWords.get(keyOf(item.words)) ?? []), item]);
  const byId = new Map(after.map((item) => [item.id, item]));
  const isEqual = (item: Item, other: FlowItem | undefined): boolean => other !== undefined && Boolean(item.words) && sameWords(item.words, other.words);
  // Two boxes can have the same words. The one in the same place goes first, then the one with the same id.
  for (const item of before) if (item.words) pair(item, byWords.get(keyOf(item.words))?.find((other) => left.has(other) && isPlaced(item, other)));
  for (const item of before) if (isEqual(item, byId.get(item.id))) pair(item, byId.get(item.id));
  for (const item of before) if (item.words) pair(item, byWords.get(keyOf(item.words))?.find((other) => left.has(other)));
  const waiting = before.filter(({ isText }) => !isText);
  for (const item of waiting) pair(item, byId.get(item.id));
  const close = waiting.filter((item) => !pairs.has(item)).flatMap((item) => [...left].map((other) => ({ item, other, score: likeness(item.words, other.words) })));
  for (const { item, other } of close.filter(({ score }) => score > 0.5).sort((a, b) => b.score - a.score)) pair(item, other);
  return pairs;
}

/** A group that is missing or new is said by itself, so what is in it is compared with the next group around it. */
function movedOf(page: DrawioPage, matches: ReadonlyMap<Item, FlowItem>, originalOf: ReadonlyMap<string, Item>, groupOf: ReadonlyMap<string, string>): string[] {
  const words = new Map([...matches.keys()].map(({ id, name }) => [id, name.replace(/ \(group\)$/, "")]));
  const before = holderIn(page, words);
  const now = (id: string): string | null => {
    let group = groupOf.get(id);
    while (group !== undefined && !originalOf.has(group)) group = groupOf.get(group);
    return group === undefined ? null : originalOf.get(group)!.id;
  };
  return [...matches].flatMap(([item, other]) => {
    const [was, is] = [item.isText ? null : before(item.id), now(other.id)];
    if (item.isText || was === is) return [];
    const place = is === null ? "no group" : `"${words.get(is)}"`;
    return [`${words.get(item.id)} is in ${place}, ${was === null ? "and was in none" : `not in "${words.get(was)}"`}`];
  });
}

type ArrowLists = Pick<Comparison, "missingArrows" | "addedArrows" | "rewordedArrows" | "changedArrows" | "shortened" | "notCompared">;

function compareArrows(page: DrawioPage, after: Line[], names: ReadonlyMap<string, string>): ArrowLists {
  const found: ArrowLists = { missingArrows: [], addedArrows: [], rewordedArrows: [], changedArrows: [], shortened: [], notCompared: [] };
  const describe = ({ from, to, words, line, heads }: Line): string => {
    const sign = { end: "->", both: "<->", none: "--", "cross or circle": "-x", unknown: "-?-" }[heads];
    return `${names.get(from) ?? (from || "(loose)")} ${sign} ${names.get(to) ?? (to || "(loose)")}${words ? ` "${words}"` : ""}${line === "solid" ? "" : ` (${line})`}`;
  };
  const isLikeIt = (line: Line, other: Line): boolean => line.line === other.line && line.heads === other.heads;
  let waiting: Line[] = [];
  for (const arrow of page.arrows) {
    const line: Line = { from: arrow.from ?? arrow.nearFrom ?? "", to: arrow.to ?? arrow.nearTo ?? "", words: arrow.words, line: arrow.line, heads: arrow.heads };
    const excuse = arrow.isHidden ? HIDDEN : isAround(page, line) ? "it joins a group with something in it, which Mermaid cannot draw" : "";
    if (!line.from || !line.to) found.notCompared.push(`${describe(line)}: ${arrow.isHidden ? HIDDEN : "an end is attached to no box"}`);
    else waiting.push({ ...line, ...(excuse ? { excuse } : {}) });
    if (arrow.marks || arrow.ends) found.notCompared.push(`${describe(line)}: ${arrow.marks ? `how many on each side, ${arrow.marks}` : `the end of the arrow, ${arrow.ends}`}`);
  }
  // The closest ones are paired first, so that two arrows between the same boxes are not mixed up.
  const pass = (isPair: (line: Line, other: Line) => boolean, say: (line: Line, other: Line) => void): void => {
    waiting = waiting.filter((line) => {
      const index = after.findIndex((other) => hasSameEnds(line, other) && isPair(line, other));
      if (index === -1) return true;
      say(line, after.splice(index, 1)[0]!);
      return false;
    });
  };
  waiting.sort((a, b) => Number(Boolean(a.excuse)) - Number(Boolean(b.excuse)));
  pass((line, other) => isLikeIt(line, other) && sameWords(line.words, other.words), () => undefined);
  pass((line, other) => isLikeIt(line, other) && isShortened(line.words, other.words), (line, other) => found.shortened.push(`${describe(line)} now says "${other.words}"`));
  pass((line, other) => sameWords(line.words, other.words), (line, other) => found.changedArrows.push(`${describe(line)} is now ${describe(other)}`));
  pass(isLikeIt, (line, other) => found.rewordedArrows.push(`${describe(line)} now says ${other.words ? `"${other.words}"` : "nothing"}`));
  pass(() => true, (line, other) => found.changedArrows.push(`${describe(line)} is now ${describe(other)}`));
  for (const line of waiting) {
    if (line.excuse) found.notCompared.push(`${describe(line)}: ${line.excuse}`);
    else found.missingArrows.push(describe(line));
  }
  found.addedArrows.push(...after.map(describe));
  return found;
}

/** An arrow with one head has a direction. */
function hasSameEnds(line: Line, other: Line): boolean {
  const canTurn = line.heads !== "end" || other.heads !== "end";
  return (line.from === other.from && line.to === other.to) || (canTurn && line.from === other.to && line.to === other.from);
}

function isAround(page: DrawioPage, { from, to }: Pick<Line, "from" | "to">): boolean {
  const isIn = (inner: string, outer: string): boolean => holderIn(page, new Set([outer]))(inner) === outer;
  return isIn(from, to) || isIn(to, from);
}
