import type { LinkTarget } from "./html.js";
import type { PanelKind } from "./parse.js";
import type { Asset } from "./types.js";

export type StatusColor = "neutral" | "purple" | "blue" | "red" | "yellow" | "green";
export type Align = "left" | "right" | "center" | null | undefined;

/** Blocks that Confluence fills in by itself. */
export type Macro = "toc" | "children";

export interface Cell {
  html: string;
  align: Align;
}

/** `lines` is the item's own text; `nested` is a rendered child task list; `after` holds blocks a task cannot contain. */
export interface TaskItem {
  done: boolean;
  text: string;
  nested: string;
  after: string;
}

/** How one paste target spells each block. The walker in render.ts does everything the targets share. */
export interface Dialect {
  paragraph(inner: string): string;
  heading(level: number, inner: string, slug: string): string;
  quote(inner: string): string;
  code(language: string, source: string): string;
  panel(kind: PanelKind, inner: string): string;
  decision(inner: string): string;
  expand(title: string, inner: string, isNested: boolean): string;
  columns(inners: string[]): string;
  /** Empty when the target has nothing like it. */
  macro(macro: Macro): string;
  /** Stands for a part that only the Confluence page has. `isAlone` when it is a block of its own. */
  kept(label: string, isAlone: boolean): string;
  taskList(items: TaskItem[]): string;
  /** An item with a checkbox inside a list that also has plain items. */
  looseCheckbox(done: boolean): string;
  /** `columns` are widths in pixels. Empty when the table sits inside another block and must fit that. */
  table(header: Cell[], rows: Cell[][], columns: number[]): string;
  status(color: StatusColor, text: string): string;
  date(iso: string): string;
  inlineCode(text: string): string;
  key(inner: string): string;
  link(target: LinkTarget, inner: string): string;
  /** Web address of another doc in the folder, when it has one. */
  resolveLocal?(path: string): string | null;
  /** A picture in the docs folder, or a diagram: the paste cannot carry either. */
  asset(asset: Asset): string;
  webImage(url: string, alt: string): string;
}

export function markerFor(asset: Asset): string {
  const kind = asset.kind === "image" ? "Image" : "Diagram";
  return `[${kind} ${asset.index}${asset.label ? `: ${asset.label}` : ""}]`;
}
