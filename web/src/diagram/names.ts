import { HIGHLIGHT_CLASS, SCREEN_ITEMS, SHAPES, iconItems, type IconItem } from "../../../src/sketch/catalogue";
import { builtInIcons, drawIcon, type IconSet } from "../../../src/sketch/icons";

/** Everything the editor borrows from the drawing engine by name. The lists themselves are in the engine's catalogue. */
export const HIGHLIGHT = HIGHLIGHT_CLASS;
/** The pen draws a box with this class as a sticky note. */
export const NOTE_CLASS = "note";
export const ICON_PACK = "sketch";

export interface Shape {
  id: string;
  name: string;
  use: string;
  /** Mermaid's name for the outline. */
  outline: string;
  brackets?: readonly [string, string];
  /** A screen is a word in front of the label. */
  screen?: string;
  className?: string;
}

const [STEP] = SHAPES as [(typeof SHAPES)[number]];
const screenNames: Record<string, string> = { "phone-screen": "Phone", "browser-screen": "Browser" };

export const shapes: Shape[] = [
  ...SHAPES.map(({ name, use, shape, brackets }) => ({ id: shape, name: name.replace(/\?$/, ""), use, outline: shape, brackets })),
  { id: "note", name: "Note", use: "A remark beside the flow.", outline: STEP.shape, brackets: STEP.brackets, className: NOTE_CLASS },
  ...SCREEN_ITEMS.map(({ name, use }) => ({
    id: name,
    name: screenNames[name] ?? name,
    use,
    outline: STEP.shape,
    brackets: STEP.brackets,
    screen: name,
  })),
];
export const PLAIN = STEP.shape;
export const isScreen = (name: string) => shapes.some(({ screen }) => screen === name);

/** Mermaid has several names for one outline. */
const SAME: Record<string, string[]> = {
  square: ["rect", "proc", "process", "rectangle", "squareRect", "note"],
  round: ["rounded", "event", "roundedRect", "state"],
  stadium: ["terminal", "pill"],
  subroutine: ["fr-rect", "subprocess", "subproc", "framed-rectangle"],
  cylinder: ["cyl", "db", "database"],
  circle: ["circ"],
  diamond: ["diam", "decision", "question"],
  hexagon: ["hex", "prepare"],
  lean_right: ["lean-r", "lean-right", "in-out"],
  doc: ["document"],
};
const family = new Map(Object.entries(SAME).flatMap(([name, others]) => others.map((other) => [other, name] as const)));
export const outlineOf = (type: string | undefined) => (type ? (family.get(type) ?? type) : PLAIN);

/** What `@{ shape: … }` calls an outline. It does not know the names that brackets have. */
export const dataName = (outline: string) => SAME[outline]?.[0] ?? outline;

export const icons: IconItem[] = iconItems();
export const iconMarkup = (name: string, set: IconSet = builtInIcons) => (Object.hasOwn(set, name) ? drawIcon(set[name]!, 64) : "");
export function findIcons(query: string, set: IconSet = builtInIcons) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const score = ({ name, use, also }: IconItem, word: string) =>
    name.startsWith(word) ? 0 : also.some((other) => other.startsWith(word)) ? 1 : (name + " " + use).toLowerCase().includes(word) ? 2 : 9;
  return iconItems(set)
    .map((icon) => ({ icon, scores: words.map((word) => score(icon, word)) }))
    .filter(({ scores }) => !scores.includes(9))
    .sort((a, b) => Math.max(0, ...a.scores) - Math.max(0, ...b.scores))
    .map(({ icon }) => icon);
}
