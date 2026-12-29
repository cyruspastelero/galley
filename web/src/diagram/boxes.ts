import { dropData, readData, setData } from "./data";
import { HIGHLIGHT, ICON_PACK, PLAIN, dataName, icons, outlineOf, shapes, type Shape } from "./names";
import { boxesOf, type Facts, type Flow, type Mention } from "./read";
import { dropFromClass } from "./arrows";
import { lineAfter, splice } from "./text";
import { asRead, encode, splitLabel } from "./words";

/** One way to write an edit, and what should be true afterwards. */
export interface Attempt {
  text: string;
  expect: (facts: Facts) => void;
}
export type Attempts = (Attempt | null)[];

const mentionsOf = ({ mentions }: Flow, box: string) => mentions.filter(({ node }) => node.name === box);
const dataOf = ({ text }: Flow, { node }: Mention) => (node.dataRange ? text.slice(node.dataRange.start, node.dataRange.end) : null);
export const vertexOf = (flow: Flow, box: string) => boxesOf(flow).find(({ id }) => id === box);
export const endOf = (text: string) => text.trimEnd().length;

interface Label {
  inner: string;
  isMarkdown: boolean;
  write: (inner: string, isQuoted: boolean) => string | null;
}

/** Every place that can hold a box's words, the one Mermaid uses first. */
function labelsOf(flow: Flow, box: string): Label[] {
  const { text } = flow;
  const mentions = mentionsOf(flow, box);
  const labels = [...mentions].reverse().flatMap((mention): Label[] => {
    const { node } = mention;
    const found: Label[] = [];
    const data = dataOf(flow, mention);
    const setting = data === null ? undefined : readData(data)?.findLast(({ key }) => key === "label");
    if (data !== null && setting) {
      const raw = data.slice(setting.valueStart, setting.end).replace(/^(["'])([\s\S]*)\1$/, "$2");
      found.push({ inner: raw, isMarkdown: false, write: (inner) => putData(flow, mention, setData(data, "label", `"${inner}"`)) });
    }
    if (node.label) {
      const { type, range } = node.label;
      const raw = text.slice(range.start, range.end);
      const isMarkdown = type === "markdown";
      const [open, close] = isMarkdown ? ['"`', '`"'] : ['"', '"'];
      const inner = isMarkdown ? raw.slice(2, -2) : type === "string" ? raw.slice(1, -1) : raw;
      const write = (next: string, isQuoted: boolean) =>
        splice(text, [{ from: range.start, to: range.end, text: isQuoted || type !== "text" ? open + next + close : next }]);
      found.push({ inner, isMarkdown, write });
    }
    return found;
  });
  const first = mentions[0];
  if (!first || labels.length) return labels;
  const data = dataOf(flow, first);
  const at = first.node.nameRange.end;
  return [
    {
      inner: vertexOf(flow, box)?.text ?? box,
      isMarkdown: false,
      write: (inner, isQuoted) =>
        data === null ? splice(text, [{ from: at, to: at, text: isQuoted ? `["${inner}"]` : `[${inner}]` }]) : putData(flow, first, setData(data, "label", `"${inner}"`)),
    },
  ];
}

function putData({ text }: Flow, { node }: Mention, data: string | null) {
  return data === null || !node.dataRange ? null : splice(text, [{ from: node.dataRange.start, to: node.dataRange.end, text: data }]);
}

export function setWords(flow: Flow, box: string, words: string): Attempts {
  return labelsOf(flow, box).map(({ inner, isMarkdown, write }) => {
    const next = splitLabel(inner).prefix + encode(words, isMarkdown);
    const text = write(next || " ", true);
    return text === null ? null : { text, expect: ({ boxes }) => (boxes[box]!.text = asRead(next)) };
  });
}

/** Puts an icon or a screen in front of the words, or takes it away. */
export function setIcon(flow: Flow, box: string, name: string | null): Attempts {
  const owner = mentionsOf(flow, box).findLast((mention) => readData(dataOf(flow, mention) ?? "")?.some(({ key }) => key === "icon"));
  if (owner) {
    const data = dataOf(flow, owner)!;
    const next = name === null ? dropData(data, "icon") : setData(data, "icon", `"${ICON_PACK}:${name}"`);
    const text = putData(flow, owner, next);
    return [text === null ? null : { text, expect: ({ boxes }) => (boxes[box]!["icon"] = name === null ? undefined : `${ICON_PACK}:${name}`) }];
  }
  return [false, true].flatMap((isQuoted) =>
    labelsOf(flow, box).map(({ inner, write }) => {
      const { words } = splitLabel(inner);
      const next = name === null ? words : `${ICON_PACK}:${name} ${words}`.trimEnd();
      const text = write(next || " ", isQuoted || !next);
      return text === null ? null : { text, expect: ({ boxes }: Facts) => (boxes[box]!.text = asRead(next)) };
    }),
  );
}

export function setClass(flow: Flow, box: string, className: string, isOn: boolean): Attempts {
  const { text } = flow;
  const mentions = mentionsOf(flow, box);
  if (isOn) {
    const expect = ({ boxes }: Facts) => void boxes[box]!.classes.push(className);
    const first = mentions.find(({ node }) => node.label) ?? mentions[0];
    const at = first?.node.dataRange?.start ?? first?.node.range.end ?? 0;
    const inline = first && !first.node.className ? splice(text, [{ from: at, to: at, text: `:::${className}` }]) : null;
    const line = splice(text, [lineAfter(text, endOf(text), `class ${box} ${className}`, bodyIndent(flow))]);
    return [inline === null ? null : { text: inline, expect }, { text: line, expect }];
  }
  const inline = mentions.flatMap(({ node }) => {
    if (node.className !== className) return [];
    const end = node.dataRange?.start ?? node.range.end;
    const written = `:::${className}`;
    return text.slice(end - written.length, end) === written ? [{ from: end - written.length, to: end, text: "" }] : [];
  });
  const lines = flow.statements.flatMap((statement) =>
    statement.type === "Class" && statement.refs.at(-1) === className && statement.refs.slice(0, -1).includes(box)
      ? [dropFromClass(text, statement.range, (name) => name === box)]
      : [],
  );
  const expect = ({ boxes }: Facts) => (boxes[box]!.classes = boxes[box]!.classes.filter((name) => name !== className));
  return [{ text: splice(text, [...inline, ...lines]), expect }];
}

/** The outline only. Notes and screens are boxes with something more. */
export function setOutline(flow: Flow, box: string, { outline, brackets }: Pick<Shape, "outline" | "brackets">): Attempts {
  const { text } = flow;
  const expect = ({ boxes }: Facts) => (boxes[box]!.outline = outline);
  const mentions = mentionsOf(flow, box);
  const labelled = mentions.findLast(({ node }) => node.label);
  const withData = mentions.findLast((mention) => readData(dataOf(flow, mention) ?? "")?.some(({ key }) => key === "shape"));
  const attempts: (string | null)[] = [];
  if (withData) {
    const data = dataOf(flow, withData)!;
    if (brackets && labelled === withData && readData(data)?.length === 1) attempts.push(rebracket(flow, labelled, brackets, false, true), rebracket(flow, labelled, brackets, true, true));
    attempts.push(putData(flow, withData, setData(data, "shape", dataName(outline))));
  }
  if (brackets && labelled) {
    attempts.push(rebracket(flow, labelled, brackets, false), rebracket(flow, labelled, brackets, true));
  } else if (!withData || labelled) {
    const target = labelled ?? mentions[0];
    const data = target && dataOf(flow, target);
    if (target && data) attempts.push(putData(flow, target, setData(data, "shape", dataName(outline))));
    else if (target && brackets) {
      const at = target.node.nameRange.end;
      attempts.push(splice(text, [{ from: at, to: at, text: `${brackets[0]}"${encode(box)}"${brackets[1]}` }]));
    } else if (target) {
      const at = target.node.range.end;
      attempts.push(splice(text, [{ from: at, to: at, text: `@{ shape: ${dataName(outline)} }` }]));
    }
  }
  return attempts.map((next) => (next === null ? null : { text: next, expect }));
}

function rebracket({ text }: Flow, { node }: Mention, [open, close]: readonly [string, string], isQuoted: boolean, isDataGone = false) {
  const { start, end } = node.label!.range;
  const raw = text.slice(start, end);
  const tail = text.slice(end, node.range.end);
  const rest = /(?::::[\w-]+)?(?:@\{[\s\S]*\})?$/.exec(tail)![0];
  const kept = isDataGone ? rest.replace(/@\{[\s\S]*\}$/, "") : rest;
  const label = isQuoted && !raw.startsWith('"') ? `"${raw.trim()}"` : raw;
  return splice(text, [{ from: node.nameRange.end, to: node.range.end, text: open + label + close + kept }]);
}

/** How far the diagram's own lines are indented. */
export function bodyIndent({ text, tree }: Flow) {
  const statement = tree.children.find(({ type }) => type !== "Header");
  const start = statement ? statement.range.start + /^\s*/.exec(text.slice(statement.range.start))![0].length : -1;
  const line = start < 0 ? null : /(?:^|[\r\n])([ \t]*)$/.exec(text.slice(0, start));
  return line ? line[1]! : "  ";
}

export interface Look {
  words: string;
  isMarkdown: boolean;
  icon: string | null;
  /** Null when the picker has no such shape. */
  shape: Shape | null;
  isHighlighted: boolean;
}

export function lookOf(flow: Flow, box: string): Look | null {
  const vertex = vertexOf(flow, box);
  if (!vertex) return null;
  const { icon, words } = splitLabel(vertex.text);
  const name = (vertex.icon ?? icon).replace(new RegExp(`^${ICON_PACK}:`), "");
  // The pen draws both with round corners.
  const outline = outlineOf(vertex.type).replace(/^round$/, PLAIN);
  const screen = shapes.find((shape) => shape.screen !== undefined && shape.screen === name);
  const special = shapes.find(({ className }) => className && vertex.classes.includes(className));
  const plain = shapes.find((shape) => !shape.screen && !shape.className && shape.outline === outline);
  return {
    words,
    isMarkdown: vertex.labelType === "markdown",
    icon: screen || !name ? null : (icons.find((item) => item.name === name)?.name ?? name),
    shape: screen ?? (outline === PLAIN && special ? special : plain) ?? null,
    isHighlighted: vertex.classes.includes(HIGHLIGHT),
  };
}
