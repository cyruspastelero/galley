import type { Element } from "../core/markup.js";
import { elements } from "./file.js";
import { MOST_LABEL_CHARS, wordsOf } from "./label.js";
import { readStyle, type Style } from "./shape.js";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Point {
  x: number;
  y: number;
}
export interface Cell {
  id: string;
  parent: string;
  kind: "box" | "arrow" | "other";
  words: string;
  style: Style;
  source: string;
  target: string;
  isVisible: boolean;
  isCollapsed: boolean;
  link: string;
  /** Where it is from the corner of its parent. */
  place: Rect;
  /** The place is a part of the parent's size, not a distance. */
  isRelative: boolean;
  /** The ends of an arrow that is attached to nothing there. */
  start: Point | null;
  end: Point | null;
}
export interface CellList {
  cells: Map<string, Cell>;
  problems: string[];
}

const numberIn = (value: string | undefined): number => {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number : 0;
};

/** Every cell by its id, in the order of the file. Labels are plain words. At most `limit` cells. */
export function readCells(root: Element, vars: Record<string, string>, limit: number): CellList {
  const cells = new Map<string, Cell>();
  const attributes = new Map<string, Record<string, string>>();
  const labels = new Map<string, string>();
  const problems: string[] = [];
  const all = root.children.filter((child) => typeof child !== "string");
  /** Numbers given to parts whose own was taken. */
  const repeated: string[] = [];
  for (const [index, outer] of all.slice(0, limit).entries()) {
    const inner = outer.tag === "mxCell" ? outer : elements(outer, "mxCell")[0];
    if (!inner) continue;
    let id = outer.attrs["id"] ?? inner.attrs["id"] ?? `(cell ${index + 1})`;
    if (cells.has(id)) {
      // Read anyway: nothing but its number is wrong. What refers to that number means the first one.
      id = `${id} (again, cell ${index + 1})`;
      if (cells.has(id)) continue;
      repeated.push(id);
    }
    attributes.set(id, outer === inner ? {} : outer.attrs);
    labels.set(id, (outer === inner ? inner.attrs["value"] : (outer.attrs["label"] ?? inner.attrs["value"])) ?? "");
    cells.set(id, toCell(id, inner, outer));
  }
  if (all.length > limit) problems.push(`The file has more than ${limit.toLocaleString("en")} parts. ${(all.length - limit).toLocaleString("en")} on this page were left out.`);
  for (const cell of cells.values()) {
    const label = labels.get(cell.id) ?? "";
    if (label.length > MOST_LABEL_CHARS) problems.push(`A label of ${label.length.toLocaleString("en")} characters was cut short.`);
    const filled = attributes.get(cell.id)?.["placeholders"] === "1" ? fill(label, cell, cells, attributes, vars) : label;
    cell.words = wordsOf(filled, cell.style["html"] === "1");
  }
  if (repeated.length) problems.push(describeRepeated(repeated.map((id) => cells.get(id)!), cells));
  return { cells, problems };
}

const MOST_NAMED = 5;

function describeRepeated(parts: Cell[], cells: ReadonlyMap<string, Cell>): string {
  const wordsOf = (id: string): string => cells.get(id)?.words || "(no words)";
  const names = parts.slice(0, MOST_NAMED).map((cell) => (cell.kind === "arrow" ? `${wordsOf(cell.source)} -> ${wordsOf(cell.target)}` : wordsOf(cell.id)));
  const more = parts.length > MOST_NAMED ? `, and ${parts.length - MOST_NAMED} more` : "";
  const labelled = new Set([...cells.values()].map(({ parent }) => parent));
  const isShared = parts.some(({ id, kind }) => kind !== "arrow" || labelled.has(id.replace(/ \(again, cell \d+\)$/, "")));
  const doubt = isShared ? " What belongs to a number that two parts have, such as an arrow or its words, was read as going to the first one. Check it in the picture." : "";
  return `${parts.length === 1 ? "1 part has" : `${parts.length} parts have`} the same number as another part: ${names.join(", ")}${more}.${doubt}`;
}

function toCell(id: string, { attrs, children }: Element, outer: Element): Cell {
  const geometry = children.filter((child) => typeof child !== "string").find(({ tag }) => tag === "mxGeometry");
  const [x, y, width, height] = ["x", "y", "width", "height"].map((name) => numberIn(geometry?.attrs[name])) as [number, number, number, number];
  const pointAs = (name: string): Point | null => {
    const point = geometry ? elements(geometry, "mxPoint").find((item) => item.attrs["as"] === name) : undefined;
    return point ? { x: numberIn(point.attrs["x"]), y: numberIn(point.attrs["y"]) } : null;
  };
  return {
    id,
    parent: attrs["parent"] ?? "",
    kind: attrs["edge"] === "1" ? "arrow" : attrs["vertex"] === "1" ? "box" : "other",
    words: "",
    style: readStyle(attrs["style"] ?? ""),
    source: attrs["source"] ?? "",
    target: attrs["target"] ?? "",
    isVisible: attrs["visible"] !== "0",
    isCollapsed: attrs["collapsed"] === "1",
    link: outer.attrs["link"] ?? "",
    place: { x, y, width, height },
    isRelative: geometry?.attrs["relative"] === "1",
    start: pointAs("sourcePoint"),
    end: pointAs("targetPoint"),
  };
}

/** Puts in the values of `%name%`: from the cell itself, from what it is in, and then from the file. */
function fill(label: string, cell: Cell, cells: ReadonlyMap<string, Cell>, attributes: ReadonlyMap<string, Record<string, string>>, vars: Record<string, string>): string {
  const places = [cell, ...ancestorsOf(cell, cells).cells].map(({ id }) => attributes.get(id) ?? {});
  return label.slice(0, MOST_LABEL_CHARS).replace(/%([\p{L}\p{N}_.-]{1,80})%/gu, (whole, name: string) => {
    if (name === "label" || name === "placeholders") return whole;
    return [...places, vars].find((values) => Object.hasOwn(values, name))?.[name]?.slice(0, 1000) ?? whole;
  });
}

const MOST_LEVELS = 200;

/** What a cell is in, nearest first. A file can say that two cells are in each other. */
export function ancestorsOf(cell: Cell, cells: ReadonlyMap<string, Cell>): { cells: Cell[]; isCircle: boolean } {
  const found: Cell[] = [];
  const seen = new Set([cell.id]);
  for (let parent = cells.get(cell.parent); parent; parent = cells.get(parent.parent)) {
    if (seen.has(parent.id) || found.length === MOST_LEVELS) return { cells: [], isCircle: true };
    seen.add(parent.id);
    found.push(parent);
  }
  return { cells: found, isCircle: false };
}
