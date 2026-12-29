import { changeArrow, dropNames, relabel, type LinkChange } from "./arrows";
import { bodyIndent, endOf, lookOf, setClass, setIcon, setOutline, setWords, vertexOf, type Attempt, type Attempts } from "./boxes";
import { HIGHLIGHT, PLAIN, shapes } from "./names";
import { canonical, factsOf, groupOf, isFlow, readFlow, type Facts, type Flow } from "./read";
import { lineAfter, replaceStatement, splice } from "./text";
import { asRead, encode } from "./words";

export type Direction = "TB" | "LR" | "BT" | "RL";
export interface Selection {
  kind: "box" | "arrow" | "group";
  id: string;
}
export type Edit =
  | { do: "words"; box: string; words: string }
  | { do: "shape"; box: string; shape: string }
  | { do: "icon"; box: string; icon: string | null }
  | { do: "highlight"; box: string; isOn: boolean }
  | { do: "add"; after: string | null }
  | { do: "connect"; from: string; to: string }
  | { do: "delete-box"; box: string }
  | { do: "arrow-words"; arrow: string; words: string }
  | { do: "dash"; arrow: string; isDashed: boolean }
  | { do: "reverse"; arrow: string }
  | { do: "delete-arrow"; arrow: string }
  | { do: "group-words"; group: string; words: string }
  | { do: "direction"; direction: Direction }
  | { do: "title"; words: string };

export type Edited = { ok: true; text: string; select?: Selection } | { ok: false; reason: string };

export const NEW_WORDS = "New step";
const REFUSED = "This part is written in a way that can’t be changed here without changing something else. Change it in the text.";

/** Applies one edit. The text comes back only if Mermaid reads it, and reads nothing else differently. */
export function applyEdit(text: string, edit: Edit): Edited {
  let current = text;
  for (const step of stepsOf(text, edit)) {
    const next = applyStep(current, step);
    if (typeof next !== "string") return next;
    current = next;
  }
  const select = selectionAfter(text, current, edit);
  return { ok: true, text: current, ...(select && { select }) };
}

type Step = (flow: Flow) => Attempts;

function applyStep(text: string, step: Step): string | Extract<Edited, { ok: false }> {
  const flow = readFlow(text);
  if (!isFlow(flow)) return { ok: false, reason: `Line ${flow.line} of the text has a problem. Correct it there first.` };
  const before = factsOf(flow);
  for (const attempt of step(flow)) if (attempt && holds(before, attempt)) return attempt.text;
  return { ok: false, reason: REFUSED };
}

function holds(before: Facts, { text, expect }: Attempt) {
  const after = readFlow(text);
  if (!isFlow(after)) return false;
  const expected = structuredClone(before);
  expect(expected);
  return canonical(expected) === canonical(factsOf(after));
}

function stepsOf(text: string, edit: Edit): Step[] {
  switch (edit.do) {
    case "words":
      return [(flow) => setWords(flow, edit.box, edit.words)];
    case "shape":
      return shapeSteps(text, edit.box, edit.shape);
    case "icon":
      return [(flow) => setIcon(flow, edit.box, edit.icon)];
    case "highlight":
      return isHighlighted(text, edit.box) === edit.isOn ? [] : [(flow) => setClass(flow, edit.box, HIGHLIGHT, edit.isOn)];
    case "add":
      return [(flow) => addBox(flow, edit.after)];
    case "connect":
      return [(flow) => connect(flow, edit.from, edit.to)];
    case "delete-box":
      return [(flow) => deleteBox(flow, edit.box)];
    case "arrow-words":
      return [(flow) => changeLinkOf(flow, edit.arrow, { words: edit.words })];
    case "dash":
      return [(flow) => changeLinkOf(flow, edit.arrow, { isDashed: edit.isDashed })];
    case "reverse":
      return [(flow) => reverse(flow, edit.arrow)];
    case "delete-arrow":
      return [(flow) => deleteArrow(flow, edit.arrow)];
    case "group-words":
      return [(flow) => renameGroup(flow, edit.group, edit.words)];
    case "direction":
      return [(flow) => turn(flow, edit.direction)];
    case "title":
      return [(flow) => setTitle(flow, edit.words)];
  }
}

function lookIn(text: string, box: string) {
  const flow = readFlow(text);
  return isFlow(flow) ? lookOf(flow, box) : null;
}
const isHighlighted = (text: string, box: string) => lookIn(text, box)?.isHighlighted ?? false;

function shapeSteps(text: string, box: string, id: string): Step[] {
  const next = shapes.find((shape) => shape.id === id);
  const now = lookIn(text, box)?.shape;
  if (!next) return [() => []];
  if (now === next) return next.outline === PLAIN && !next.screen && !next.className ? [(flow) => setOutline(flow, box, next)] : [];
  return [
    ...(now?.screen ? [(flow: Flow) => setIcon(flow, box, null)] : []),
    ...(now?.className ? [(flow: Flow) => setClass(flow, box, now.className!, false)] : []),
    ...(now?.outline === next.outline ? [] : [(flow: Flow) => setOutline(flow, box, next)]),
    ...(next.screen ? [(flow: Flow) => setIcon(flow, box, next.screen!)] : []),
    ...(next.className ? [(flow: Flow) => setClass(flow, box, next.className!, true)] : []),
  ];
}

function freeName(text: string) {
  for (let count = 1; ; count += 1) if (!new RegExp(`\\bstep${count}\\b`, "i").test(text)) return `step${count}`;
}

const arrowFacts = (start: string, end: string): Facts["arrows"][number] => ({
  start,
  end,
  text: "",
  type: "arrow_point",
  stroke: "normal",
  length: 1,
  classes: [],
  isUserDefinedId: false,
  isMarkdown: false,
  name: "",
});

function addBox(flow: Flow, after: string | null): Attempts {
  const { text } = flow;
  const name = freeName(text);
  const group = after === null ? null : groupOf(flow, after);
  const box = `${name}["${NEW_WORDS}"]`;
  const expect = ({ boxes, arrows, groups }: Facts) => {
    boxes[name] = { text: NEW_WORDS, outline: PLAIN, classes: [], styles: [], props: {}, isMarkdown: false, more: {} };
    if (after !== null) arrows.push(arrowFacts(after, name));
    if (group) groups[group]!.nodes.push(name);
  };
  const last = (line: string) => lineAfter(text, endOf(text), line, bodyIndent(flow));
  if (after === null) return [{ text: splice(text, [last(box)]), expect }];
  const line = `${after} --> ${box}`;
  const near = flow.mentions.findLast((mention) => mention.node.name === after && mention.group === group)?.chain.range.end;
  const attempts: string[] = [];
  if (near !== undefined) {
    const at = text.slice(0, near).trimEnd().length;
    attempts.push(splice(text, [lineAfter(text, at, line)]), splice(text, [{ from: at, to: at, text: "; " + line }]));
    if (group) attempts.push(splice(text, [lineAfter(text, at, box), last(`${after} --> ${name}`)]));
  }
  attempts.push(splice(text, [last(line)]));
  return attempts.map((next) => ({ text: next, expect }));
}

function connect(flow: Flow, from: string, to: string): Attempts {
  const { text } = flow;
  const line = lineAfter(text, endOf(text), `${from} --> ${to}`, bodyIndent(flow));
  return [{ text: splice(text, [line]), expect: ({ arrows }) => void arrows.push(arrowFacts(from, to)) }];
}

function deleteBox(flow: Flow, box: string): Attempts {
  if (!vertexOf(flow, box)) return [];
  const gone = flow.model.edges.filter(({ start, end, isUserDefinedId }) => isUserDefinedId && (start === box || end === box)).map(({ id }) => id);
  const names = new Set([box, ...gone]);
  const expect = (facts: Facts) => {
    delete facts.boxes[box];
    facts.arrows = facts.arrows.filter(({ start, end }) => start !== box && end !== box);
    for (const group of Object.values(facts.groups)) group.nodes = group.nodes.filter((name) => name !== box);
    for (const [key, value] of Object.entries(facts.rest)) {
      if (Array.isArray(value)) facts.rest[key] = value.filter((item: unknown) => !isAbout(item, box) || key === "classes");
    }
  };
  return [false, true].map((keepLone) => ({ text: dropNames(flow, names, keepLone), expect }));
}

const isAbout = (item: unknown, box: string) => (Array.isArray(item) ? item[0] === box : !!item && typeof item === "object" && "id" in item && item.id === box);

const arrowOf = (flow: Flow, id: string) => flow.arrows.find(({ edge }) => edge.edgeId === id);
const recordOf = (flow: Flow, id: string) => flow.model.edges.findIndex((edge) => edge.id === id);

function changeLinkOf(flow: Flow, id: string, change: LinkChange): Attempts {
  const arrow = arrowOf(flow, id);
  const index = recordOf(flow, id);
  if (!arrow || index < 0) return [];
  const { text } = flow.model.edges[index]!;
  const isMarkdown = flow.model.edges[index]!.labelType === "markdown";
  const expect = ({ arrows }: Facts) => {
    const facts = arrows[index]!;
    if (change.words !== undefined) facts.text = asRead(relabel(labelSource(flow, arrow.edge.label?.range) ?? text, change.words, isMarkdown));
    if (change.words !== undefined && !facts.text) facts["isMarkdown"] = false;
    if (change.isDashed !== undefined) facts.stroke = change.isDashed ? "dotted" : "normal";
  };
  return [false, true].map((keepLone) => attempt(changeArrow(flow, arrow, change, keepLone), expect));
}

function labelSource({ text }: Flow, range: { start: number; end: number } | undefined) {
  return range && text.slice(range.start, range.end).replace(/^"`?|`?"$/g, "");
}

const attempt = (text: string | null, expect: Attempt["expect"]): Attempt | null => (text === null ? null : { text, expect });

function reverse(flow: Flow, id: string): Attempts {
  const arrow = arrowOf(flow, id);
  const index = recordOf(flow, id);
  if (!arrow || index < 0) return [];
  const expect = ({ arrows }: Facts) => {
    const facts = arrows[index]!;
    [facts.start, facts.end] = [facts.end, facts.start];
  };
  return [attempt(changeArrow(flow, arrow, { reverse: true }), expect)];
}

function deleteArrow(flow: Flow, id: string): Attempts {
  const arrow = arrowOf(flow, id);
  const index = recordOf(flow, id);
  if (!arrow || index < 0) return [];
  const { isUserDefinedId } = flow.model.edges[index]!;
  const expect = ({ arrows }: Facts) => void arrows.splice(index, 1);
  return [false, true].map((keepLone) => {
    const text = changeArrow(flow, arrow, { drop: true }, keepLone);
    if (text === null || !isUserDefinedId) return attempt(text, expect);
    // Settings for a named arrow would turn into a box of that name.
    const rest = readFlow(text);
    return attempt(isFlow(rest) ? dropNames(rest, new Set([id]), true) : null, expect);
  });
}

function renameGroup(flow: Flow, id: string, words: string): Attempts {
  const { text } = flow;
  const group = flow.groups.find(({ name }) => name === id);
  const range = group?.title?.range;
  if (!range || !words.trim()) return [];
  const label = `"${encode(words)}"`;
  const expect = ({ groups }: Facts) => {
    groups[id]!.title = asRead(encode(words));
    groups[id]!["isMarkdown"] = false;
  };
  const isName = text.slice(range.start, range.end) === id;
  const named = splice(text, [{ from: range.start, to: range.end, text: `${id}[${label}]` }]);
  const titled = splice(text, [{ from: range.start, to: range.end, text: label }]);
  return (isName ? [named] : [titled, named]).map((next) => ({ text: next, expect }));
}

function turn(flow: Flow, direction: Direction): Attempts {
  const header = flow.tree.children.find(({ type }) => type === "Header");
  if (!header) return [];
  const { start, end } = header.range;
  const written = flow.text.slice(start, end);
  const word = direction === "TB" ? "TD" : direction;
  const known = /^(\S+[ \t]+)(?:TB|TD|BT|LR|RL|[v<>^])/.exec(written);
  const next = known ? known[1]! + word + written.slice(known[0].length) : written.replace(/^[\w-]+/, (keyword) => `${keyword} ${word}`);
  return [{ text: splice(flow.text, [{ from: start, to: end, text: next }]), expect: ({ rest }) => (rest.direction = direction) }];
}

function setTitle(flow: Flow, words: string): Attempts {
  const { text, tree } = flow;
  const title = words.replace(/\s+/g, " ").trim();
  const expect = ({ rest }: Facts) => (rest.accTitle = title);
  const written = tree.children.findLast(({ type }) => type === "AccTitle");
  if (written) return [{ text: splice(text, [replaceStatement(text, written.range, title ? [`accTitle: ${title}`] : [])]), expect }];
  const header = tree.children.find(({ type }) => type === "Header");
  if (!header || !title) return [{ text, expect }];
  return [{ text: splice(text, [lineAfter(text, header.range.end, `accTitle: ${title}`, bodyIndent(flow))]), expect }];
}

function selectionAfter(before: string, after: string, edit: Edit): Selection | undefined {
  if (edit.do === "add") return { kind: "box", id: freeName(before) };
  if (edit.do !== "connect" && edit.do !== "reverse") return undefined;
  const [old, flow] = [readFlow(before), readFlow(after)];
  if (!isFlow(flow) || !isFlow(old)) return undefined;
  const turned = edit.do === "reverse" ? old.model.edges.find(({ id }) => id === edit.arrow) : undefined;
  const [from, to] = edit.do === "connect" ? [edit.from, edit.to] : [turned?.end, turned?.start];
  const id = flow.model.edges.findLast(({ start, end }) => start === from && end === to)?.id;
  return id === undefined ? undefined : { kind: "arrow", id };
}

