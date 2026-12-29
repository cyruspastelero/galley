import { arrow, box, model } from "./drawio-kit.js";

/** Flowcharts made by chance, the same one for the same seed, and one change to them. */
export interface Diagram {
  boxes: { id: string; words: string; group: string | null }[];
  groups: { id: string; words: string; group: string | null }[];
  arrows: { from: string; to: string; words: string; line: "solid" | "dashed"; heads: "end" | "both" | "none" }[];
}
export type Random = () => number;

export function seeded(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

const VERBS = ["Check", "Approve", "Reject", "Send", "Delete", "Keep", "Pay", "Refund", "Ship"];
const THINGS = ["order", "invoice", "the parcel", "a refund", "stock < 5", "price > 100", "5 kg", "client's note", "A & B", "50% off", "copy #2", "año", "注文", "end", "x ** 2", "2 + 3", "list [old]", '"draft"'];
const LABELS = ["", "", "yes", "no", "if approved", "if not approved", "x > 100", "x < 100", "+", "-", "after 5 days", "a | b", "=", "!"];
const SYMBOLS = ["+", "-", "<", ">", "=", "%", "&", "#", "!", "?", "*", "/", "€"];
const EXTRA = ["not", "never", "only", "7", "kg", "manual", "without"];
const LINES = ["solid", "dashed"] as const;
const HEADS = ["end", "both", "none"] as const;

const pick = <T>(random: Random, items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
const other = <T>(random: Random, items: readonly T[], not: T): T | undefined => pick(random, [undefined, ...items].slice(1).filter((item) => item !== not) as T[]);

export function randomDiagram(random: Random): Diagram {
  const groups = Array.from({ length: Math.floor(random() * 4) }, (_, index) => ({ id: `g${index}`, words: `${pick(random, ["Sales", "Warehouse", "Finance"])} ${index + 1}`, group: index > 0 && random() < 0.4 ? `g${Math.floor(random() * index)}` : null }));
  const boxes = Array.from({ length: 2 + Math.floor(random() * 7) }, (_, index) => ({ id: `b${index}`, words: `${pick(random, VERBS)} ${pick(random, THINGS)}`, group: groups.length && random() < 0.6 ? pick(random, groups).id : null }));
  // An empty group is a box in draw.io.
  for (const [index, { id }] of groups.entries()) boxes.push({ id: `i${index}`, words: `Inside ${index + 1}`, group: id });
  const arrows = Array.from({ length: 1 + Math.floor(random() * 9) }, () => {
    const from = pick(random, boxes).id;
    return { from, to: other(random, boxes.map(({ id }) => id), from)!, words: pick(random, LABELS), line: pick(random, LINES), heads: random() < 0.7 ? ("end" as const) : pick(random, HEADS) };
  });
  return { boxes, groups, arrows };
}

export function drawioOf({ boxes, groups, arrows }: Diagram): string {
  const inside = (group: string | null): string => group ?? "1";
  return model(
    ...groups.map(({ id, words, group }, index) => box(id, words, { style: "swimlane;", parent: inside(group), at: [index * 5000, 5000, 3000, 3000] })),
    ...boxes.map(({ id, words, group }, index) => box(id, words, { style: "rounded=0;", parent: inside(group), at: [index * 200, 100, 120, 60] })),
    ...arrows.map(({ from, to, words, line, heads }, index) => arrow(`e${index}`, from, to, words, `${line === "dashed" ? "dashed=1;" : ""}${{ end: "", both: "startArrow=classic;", none: "endArrow=none;" }[heads]}`)),
  );
}

const label = (words: string): string => `"${words.replace(/[^\p{L}\p{N} ]/gu, (character) => `#${character.codePointAt(0)};`)}"`;

/** Written by hand, not by Galley's own draft. The names of the boxes say nothing. */
export function mermaidOf({ boxes, groups, arrows }: Diagram, isBackwards: boolean): string {
  const write = (parent: string | null): string[] => [
    ...boxes.filter(({ group }) => group === parent).map(({ id, words }) => `z${id}[${label(words)}]`),
    ...groups.filter(({ group }) => group === parent).flatMap(({ id, words }) => [`subgraph z${id} [${label(words)}]`, ...write(id), "end"]),
  ];
  const links = { end: ["-->", "-.->"], both: ["<-->", "<-.->"], none: ["---", "-.-"] };
  const lines = arrows.map(({ from, to, words, line, heads }) => `z${from} ${links[heads][line === "solid" ? 0 : 1]}${words ? `|${label(words)}|` : ""} z${to}`);
  return ["flowchart LR", ...write(null), ...(isBackwards ? lines.reverse() : lines)].join("\n");
}

/** By words, so it does not depend on what is being tested. Equal does not mean the same, but different means different. */
export function isAlike(first: Diagram, second: Diagram): boolean {
  const print = ({ boxes, groups, arrows }: Diagram): string => {
    const all = new Map([...boxes, ...groups].map((item) => [item.id, item]));
    const pathOf = (id: string | null): string => (id === null ? "" : `${pathOf(all.get(id)!.group)}/${all.get(id)!.words}`);
    const lines = arrows.map(({ from, to, words, line, heads }) => {
      const ends = [pathOf(from), pathOf(to)];
      return JSON.stringify([...(heads === "end" ? ends : ends.sort()), words, line, heads]);
    });
    return JSON.stringify([boxes.map(({ id }) => pathOf(id)).sort(), groups.map(({ id }) => pathOf(id)).sort(), lines.sort()]);
  };
  return print(first) === print(second);
}

type Change = (diagram: Diagram, random: Random) => boolean;
const reword = (words: string, random: Random): string => {
  const parts = words.split(" ");
  const index = Math.floor(random() * (parts.length + 1));
  return [...parts.slice(0, index), pick(random, EXTRA), ...parts.slice(index + (random() < 0.5 ? 1 : 0))].join(" ");
};
const swapSymbol = (words: string, random: Random): string => {
  const found = [...words.matchAll(/[^\p{L}\p{N}\s]/gu)];
  if (!found.length) return `${words} ${pick(random, SYMBOLS)}`.trim();
  const { index, 0: symbol } = pick(random, found);
  return `${words.slice(0, index)}${random() < 0.3 ? "" : other(random, SYMBOLS, symbol)}${words.slice(index + symbol.length)}`.trim();
};

const CHANGES = {
  "a box dropped": ({ boxes, arrows }, random) => {
    const [gone] = boxes.splice(Math.floor(random() * boxes.length), 1);
    arrows.splice(0, arrows.length, ...arrows.filter(({ from, to }) => from !== gone!.id && to !== gone!.id));
    return true;
  },
  "an arrow dropped": ({ arrows }, random) => arrows.splice(Math.floor(random() * arrows.length), 1).length > 0,
  "a group dropped": ({ boxes, groups }, random) => {
    const [gone] = groups.splice(Math.floor(random() * groups.length), 1);
    for (const item of [...boxes, ...groups]) if (gone && item.group === gone.id) item.group = gone.group;
    return gone !== undefined;
  },
  "a box added": ({ boxes }, random) => boxes.push({ id: "new", words: pick(random, boxes).words, group: null }) > 0,
  "an arrow added": ({ boxes, arrows }, random) => {
    const from = pick(random, boxes).id;
    return arrows.push({ from, to: other(random, boxes.map(({ id }) => id), from)!, words: pick(random, LABELS), line: pick(random, LINES), heads: pick(random, HEADS) }) > 0;
  },
  "an arrow to another box": ({ boxes, arrows }, random) => {
    const line = pick(random, arrows);
    const to = other(random, boxes.map(({ id }) => id).filter((id) => id !== line.from), line.to);
    if (to) line.to = to;
    return to !== undefined;
  },
  "an arrow turned around": ({ arrows }, random) => {
    const line = pick(random, arrows);
    [line.from, line.to] = [line.to, line.from];
    return true;
  },
  "a box with other words": ({ boxes }, random) => {
    const item = pick(random, boxes);
    item.words = reword(item.words, random);
    return true;
  },
  "an arrow with other words": ({ arrows }, random) => {
    const line = pick(random, arrows);
    line.words = reword(line.words, random).trim();
    return true;
  },
  "a group with other words": ({ groups }, random) => {
    if (groups.length) groups[0]!.words = reword(groups[0]!.words, random);
    return groups.length > 0;
  },
  "another symbol": ({ boxes, arrows }, random) => {
    const item = pick(random, [...boxes, ...arrows]);
    item.words = swapSymbol(item.words, random);
    return item.words !== "";
  },
  "two boxes that changed places": ({ boxes }, random) => {
    const first = pick(random, boxes);
    const second = other(random, boxes, first)!;
    [first.words, second.words] = [second.words, first.words];
    return true;
  },
  "another arrowhead": ({ arrows }, random) => {
    const line = pick(random, arrows);
    line.heads = other(random, HEADS, line.heads)!;
    return true;
  },
  "another line": ({ arrows }, random) => {
    const line = pick(random, arrows);
    line.line = other(random, LINES, line.line)!;
    return true;
  },
  "a box in another group": ({ boxes, groups }, random) => {
    const item = pick(random, boxes);
    const group = other(random, [null, ...groups.map(({ id }) => id)], item.group);
    if (group !== undefined) item.group = group;
    return group !== undefined;
  },
} satisfies Record<string, Change>;
export const KINDS = Object.keys(CHANGES) as (keyof typeof CHANGES)[];

/** Null when this diagram has nothing of that kind to change. */
export function change(diagram: Diagram, kind: keyof typeof CHANGES, random: Random): Diagram | null {
  const copy = structuredClone(diagram);
  return (CHANGES[kind] as Change)(copy, random) ? copy : null;
}
