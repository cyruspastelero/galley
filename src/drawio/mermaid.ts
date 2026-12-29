import type { Arrow, Box, DrawioPage, Group } from "./types.js";

export interface Draft {
  /** Null when Mermaid's flowchart is the wrong kind, and `reason` says why. */
  code: string | null;
  reason: string;
  /** What the draft leaves out or guesses. */
  notes: string[];
}

const SHAPES: Record<string, (label: string) => string> = {
  decision: (label) => `{${label}}`,
  "start or end": (label) => `([${label}])`,
  database: (label) => `[(${label})]`,
  subprocess: (label) => `[[${label}]]`,
  preparation: (label) => `{{${label}}}`,
  "input or output": (label) => `[/${label}/]`,
  circle: (label) => `((${label}))`,
  document: (label) => `@{ shape: doc, label: ${quoted(label)} }`,
  cloud: (label) => `@{ shape: cloud, label: ${quoted(label)} }`,
};

const MOST_BOXES = 200;
const none = (reason: string): Draft => ({ code: null, reason, notes: [] });
const quoted = (label: string): string => (label.startsWith('"') ? label : `"${label}"`);

/** A flowchart with the same boxes, groups and arrows. It is a start: the agent still picks the words and the layout. */
export function draftOf(page: DrawioPage, title: string): Draft {
  if (page.unread) return none(page.unread);
  const boxes = page.boxes.filter(({ isHidden }) => !isHidden);
  const arrows = page.arrows.filter(({ isHidden }) => !isHidden);
  const size = boxes.length + page.groups.length;
  if (size > MOST_BOXES) return none(`It has ${size} boxes and groups, too many for one diagram. Draw the parts that matter by themselves.`);
  if (boxes.some(({ rows }) => rows)) return none("It has tables, so it is a data model or a class diagram. Write it from the rows and arrows below.");
  if (boxes.some(({ shape }) => shape === "lifeline")) return none("It is a sequence diagram. Write it from the arrows, in order from top to bottom.");
  const joined = arrows.map((arrow) => ({ ...arrow, from: arrow.from ?? arrow.nearFrom ?? null, to: arrow.to ?? arrow.nearTo ?? null }));
  const complete = joined.filter((arrow): arrow is Joined => arrow.from !== null && arrow.to !== null);
  if (!complete.length) return none("No arrow joins two boxes, so it is not a flowchart.");

  const used = new Set(complete.flatMap(({ from, to }) => [from, to]));
  const groups = page.groups.filter(({ isHidden, words, id }) => !isHidden && (words || used.has(id)));
  const holders = new Map(page.groups.map(({ id, group }) => [id, group]));
  const shown = new Set(groups.map(({ id }) => id));
  const holderOf = (id: string | null): string | null => {
    let holder = id;
    while (holder !== null && !shown.has(holder)) holder = holders.get(holder) ?? null;
    return holder;
  };
  const isWithin = (inner: string, outer: string): boolean => {
    for (let holder = parents.get(inner) ?? null; holder !== null; holder = parents.get(holder) ?? null) if (holder === outer) return true;
    return false;
  };
  const parents = new Map<string, string | null>([...groups, ...boxes].map(({ id, group }) => [id, holderOf(group)]));

  const write = (parent: string | null, indent: string): string[] => [
    ...boxes.filter(({ id }) => parents.get(id) === parent).map((box) => indent + nodeOf(box)),
    ...groups.filter(({ id }) => parents.get(id) === parent).flatMap((group) => [`${indent}subgraph ${group.id} [${labelOf(group.words || group.id)}]`, ...write(group.id, `${indent}  `), `${indent}end`]),
  ];
  const listed = new Set([...parents.keys()]);
  const drawable = complete.filter(({ from, to }) => listed.has(from) && listed.has(to) && !isWithin(from, to) && !isWithin(to, from));
  const guessed = arrows.filter(({ from, to, nearFrom, nearTo }) => (from ?? nearFrom) && (to ?? nearTo) && !(from && to)).length;
  const missing = arrows.length - drawable.length;
  const hidden = [...page.boxes, ...page.groups, ...page.arrows].filter(({ isHidden }) => isHidden).length;
  return {
    code: [`flowchart ${page.flow === "right" ? "LR" : "TD"}`, `  accTitle: ${titleOf(title)}`, ...write(null, "  "), ...drawable.map((arrow) => `  ${lineOf(arrow)}`)].join("\n"),
    reason: "",
    notes: [
      ...(guessed ? [`Arrows that only come close to a box in the original: ${guessed}. Check them in the picture.`] : []),
      ...(missing ? [`Arrows left out: ${missing}. An end is loose, or it joins a group with something inside it.`] : []),
      ...(hidden ? [`Parts left out because they are hidden or in a collapsed group: ${hidden}. Draw them if they still matter.`] : []),
      ...(page.texts.length ? [`Loose text left out: ${page.texts.length}. Put what still matters in the text around the diagram.`] : []),
      ...(boxes.length > 12 ? [`It has ${boxes.length} boxes. Above 12, two diagrams are easier to read.`] : []),
    ],
  };
}

type Joined = Arrow & { from: string; to: string };

function nodeOf({ id, words, shape }: Box): string {
  return id + (Object.hasOwn(SHAPES, shape) ? SHAPES[shape]! : (label: string) => `[${label}]`)(labelOf(words || shape));
}

function lineOf({ from, to, words, line, heads }: Joined): string {
  const ends = { end: ["-->", "-.->"], both: ["<-->", "<-.->"], none: ["---", "-.-"] }[heads];
  return `${from} ${line === "dashed" ? ends[1] : ends[0]}${words ? `|${labelOf(words)}|` : ""} ${to}`;
}

const PLAIN = /^[\p{L}\p{N}][\p{L}\p{N} ]*$/u;
const OWN_WORDS = /\b(?:end|graph|subgraph|flowchart|style|class|click|default|direction)\b/i;
const CODES: Record<string, string> = { '"': "#quot;", "#": "#35;", "&": "#amp;", "<": "#lt;", ">": "#gt;", "`": "#96;", "%": "#37;", "\\": "#92;", "*": "#42;" };

/** Anything but plain words goes in quotes, where only a few characters still mean something. */
function labelOf(words: string): string {
  if (PLAIN.test(words) && !OWN_WORDS.test(words)) return words;
  // Galley would draw a picture for a label that starts like this.
  const text = words.replace(/["#&<>`%\\*]/g, (character) => CODES[character]!).replace(/sketch:/gi, "sketch#58;");
  return `"${text}"`;
}

const titleOf = (title: string): string => title.replace(/[^\p{L}\p{N} ,.'()-]/gu, " ").replace(/\s+/g, " ").trim() || "Diagram";
