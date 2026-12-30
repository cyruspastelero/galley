import { builtInIcons, type IconSet } from "./icons.js";

/**
 * Everything a diagram can be drawn with, in one list. The app's editor, `galley draw --icons` and the asset pages all
 * read it, so a new shape or icon is added here (or in assets/sketch/icons) and nowhere else.
 */
export interface CatalogueItem {
  name: string;
  /** When to use it. */
  use: string;
  /** What to write in the diagram. */
  code: string;
}
export interface ShapeItem extends CatalogueItem {
  /** Mermaid's name for the shape: what its parser reports for brackets, or what goes in `@{ shape: … }`. */
  shape: string;
  /** What goes on each side of the label: `[` and `]`. Shapes without brackets are written as `@{ shape: … }`. */
  brackets?: readonly [string, string];
}
export interface Family {
  title: string;
  /** How to put an item in a diagram that starts with `flowchart LR`, when its code is not a whole line. */
  about: string;
  items: CatalogueItem[];
}

/** The class that turns a box into a sticky note. */
export const NOTE_CLASS = "note";

/** The class that puts the marker behind a label. */
export const HIGHLIGHT_CLASS = "key";

const bracketed = (name: string, shape: string, open: string, close: string, use: string): ShapeItem => ({ name, shape, use, brackets: [open, close], code: `A${open}${name}${close}` });
const named = (name: string, shape: string, use: string): ShapeItem => ({ name, shape, use, code: `A@{ shape: ${shape}, label: "${name}" }` });

export const SHAPES: ShapeItem[] = [
  bracketed("Step", "square", "[", "]", "Something that happens. The usual box."),
  bracketed("Start or end", "stadium", "([", "])", "Where a flow starts or stops."),
  bracketed("Decision?", "diamond", "{", "}", "A question. Label every arrow that leaves it."),
  bracketed("Database", "cylinder", "[(", ")]", "Where data is kept."),
  bracketed("Subprocess", "subroutine", "[[", "]]", "A step explained in another diagram."),
  bracketed("Circle", "circle", "((", "))", "A point where paths meet, or a letter that continues elsewhere."),
  bracketed("Input or output", "lean_right", "[/", "/]", "Data that comes in or goes out."),
  bracketed("Preparation", "hexagon", "{{", "}}", "Setting up before the main steps."),
  named("Document", "doc", "A file, form or report."),
  named("Outside service", "cloud", "A system that somebody else runs."),
];

export const LINES: CatalogueItem[] = [
  { name: "Arrow", use: "What comes next.", code: "A --> B" },
  { name: "Arrow with words", use: "Why or when it goes this way.", code: "A -->|Yes| B" },
  { name: "Dashed arrow", use: "Something optional, or that happens later.", code: "A -.-> B" },
  { name: "Thick arrow", use: "The main path.", code: "A ==> B" },
  { name: "Line", use: "Two things belong together, in no order.", code: "A --- B" },
  { name: "Arrow both ways", use: "Two parts send to each other.", code: "A <--> B" },
  { name: "Line with dots", use: "Two things are joined, such as a plug and a socket.", code: "A o--o B" },
  { name: "Line with crosses", use: "The way is blocked.", code: "A x--x B" },
];

export const GROUPS: CatalogueItem[] = [
  { name: "Group", use: "Parts that belong to one system or team.", code: "flowchart LR\n  subgraph service [Refund service]\n    A[API] --> B[Worker]\n  end" },
  { name: "Lanes", use: "Who does what: one lane for each person or team.", code: "swimlane LR\n  subgraph Customer\n    A[Asks]\n  end\n  subgraph Support\n    B[Answers]\n  end\n  A --> B" },
];

export const SCREEN_ITEMS: CatalogueItem[] = [
  { name: "phone-screen", use: "A screen of a phone app.", code: "A[sketch:phone-screen Order list]" },
  { name: "browser-screen", use: "A page of a website.", code: "A[sketch:browser-screen Checkout]" },
];

export const HIGHLIGHT: CatalogueItem = { name: "Highlight", use: "The one thing to notice. Use it once in a diagram.", code: `A[Paid back]:::${HIGHLIGHT_CLASS}` };

export const NOTE: CatalogueItem = { name: "Note", use: "A remark beside the flow. Join it with a plain line.", code: `A[Refunds take 3 days]:::${NOTE_CLASS}` };

export interface IconItem extends CatalogueItem {
  /** The heading it is listed under. */
  group: string;
  /** Other words people look for it by. */
  also: string[];
}

export function iconItems(icons: IconSet = builtInIcons): IconItem[] {
  return Object.entries(icons).map(([name, { use, group, also }]) => ({ name, use, group, also, code: `A[sketch:${name} Label]` }));
}

/** The icons under their headings, in the order of index.json. */
export function iconGroups(items: IconItem[]): { title: string; items: IconItem[] }[] {
  return [...new Set(items.map(({ group }) => group))].map((title) => ({ title, items: items.filter(({ group }) => group === title) }));
}

/** Every family, in the order people meet them. */
export function catalogue(icons: IconSet = builtInIcons): Family[] {
  return [
    { title: "Shapes", about: "Write one as a line in a `flowchart`.", items: SHAPES },
    { title: "Lines and arrows", about: "Write one between two shapes in a `flowchart`.", items: LINES },
    { title: "Groups", about: "These are whole diagrams.", items: GROUPS },
    { title: "Screens", about: "Put `sketch:` and the name in front of a label.", items: SCREEN_ITEMS },
    { title: "Note", about: `Add \`:::${NOTE_CLASS}\` after a shape.`, items: [NOTE] },
    { title: "Highlight", about: `Add \`:::${HIGHLIGHT_CLASS}\` after a shape.`, items: [HIGHLIGHT] },
    { title: "Icons", about: "Put `sketch:` and the name in front of a label.", items: iconItems(icons) },
  ];
}

/** An item's code as a diagram that draws on its own. */
export function wholeDiagram({ code }: CatalogueItem): string {
  return /^(flowchart|swimlane)\b/.test(code) ? code : `flowchart LR\n  ${code}`;
}
