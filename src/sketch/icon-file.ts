import { INK, MARKER, NIB, PAPER, Pen, seedFrom, sub, size, type Point } from "./pen.js";
import { readMarkup, writeAttrs, MarkupError, type Element } from "./markup.js";
import { readPath, segmentEnd, type SubPath } from "./path.js";
import { connector, outline, paint } from "./shapes.js";

export const ICON_SIZE = 64;
/** An icon is a few kilobytes. Anything bigger is a picture, not an icon. */
export const MAX_ICON_BYTES = 24 * 1024;
export const ICON_NAME = /^[a-z][a-z0-9-]{0,39}$/;
const LEAST_WIDTH = 1.5;
const MOST_WIDTH = 3;
const MARGIN = 3;
/** No honest icon draws this far outside its square, and huge numbers stop being numbers once they are added up. */
const FARTHEST = ICON_SIZE * 4;
const MOST_STROKES = 24;

const PAINTS = ["fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "opacity"];
const GEOMETRY: Record<string, string[]> = {
  svg: ["xmlns", "viewBox", "width", "height"],
  g: [],
  path: ["d"],
  rect: ["x", "y", "width", "height", "rx", "ry"],
  circle: ["cx", "cy", "r"],
  ellipse: ["cx", "cy", "rx", "ry"],
  line: ["x1", "y1", "x2", "y2"],
  polyline: ["points"],
  polygon: ["points"],
};
const COLORS = new Set(["none", INK, MARKER, PAPER, "#fff", "white"]);

export class IconError extends Error {}

/** Refuses anything but simple drawing. An icon comes from a folder somebody may have sent you. */
export function readIconFile(source: string, isOurs = false): Element {
  if (source.length > MAX_ICON_BYTES) throw new IconError(`It is larger than ${MAX_ICON_BYTES / 1024} KB. Draw it with fewer strokes.`);
  let root: Element;
  try {
    root = readMarkup(source.trim());
  } catch (error: unknown) {
    if (error instanceof MarkupError) throw new IconError(error.message);
    throw error;
  }
  assertPlain(root, isOurs);
  return root;
}

function assertPlain(element: Element, isOurs: boolean, isTop = true): void {
  const allowed = Object.hasOwn(GEOMETRY, element.tag) && (isTop || element.tag !== "svg") ? GEOMETRY[element.tag]! : null;
  if (!allowed) throw new IconError(`<${element.tag}> is not allowed. Use only path, line, rect, circle, ellipse, polyline, polygon and g.`);
  for (const [name, value] of Object.entries(element.attrs)) {
    if (isOurs && name === "transform" && /^[a-z0-9 ,.()-]*$/.test(value)) continue;
    if (!allowed.includes(name) && !PAINTS.includes(name)) throw new IconError(`${name}="…" on <${element.tag}> is not allowed. Remove it.`);
    if ((name === "fill" || name === "stroke") && !/^(#[\da-f]{3,8}|[a-z]+)$/i.test(value)) throw new IconError(`${name} must be a plain colour such as ${INK}.`);
  }
  for (const child of element.children) {
    if (typeof child !== "string") assertPlain(child, isOurs, false);
    else if (child.trim()) throw new IconError("An icon cannot hold text. Draw it instead.");
  }
}

interface Mark {
  paths: SubPath[];
  paints: Record<string, string>;
}

function marksOf(element: Element, inherited: Record<string, string> = {}): Mark[] {
  const paints = { ...inherited, ...Object.fromEntries(Object.entries(element.attrs).filter(([name]) => PAINTS.includes(name))) };
  if (element.tag === "svg" || element.tag === "g") return element.children.flatMap((child) => (typeof child === "string" ? [] : marksOf(child, paints)));
  const paths = pathsOf(element);
  if (!paths) throw new IconError(`The numbers on <${element.tag}> cannot be read. Check them.`);
  if (!paths.length) throw new IconError(`<${element.tag}> draws nothing. Check its numbers, or remove it.`);
  const isNear = (values: readonly number[]): boolean => values.every((value) => Math.abs(value) <= FARTHEST);
  if (!paths.every(({ start, segments }) => isNear(start) && segments.every((segment) => isNear(segment.isLine ? segment.end : segment.curve))))
    throw new IconError(`<${element.tag}> goes far outside the icon. Keep every number between 0 and ${ICON_SIZE}.`);
  if (!isNear([Number.parseFloat(paints["stroke-width"] ?? "") || 0])) throw new IconError(`stroke-width is far too large. Set it between ${LEAST_WIDTH} and ${MOST_WIDTH}.`);
  return [{ paths, paints }];
}

/** Every plain SVG shape as paths, or null when its numbers make no sense. */
export function pathsOf({ tag, attrs }: Element): SubPath[] | null {
  const n = (name: string): number => Number.parseFloat(attrs[name] ?? "0");
  const oval = (cx: number, cy: number, rx: number, ry: number): string => `M${cx - rx},${cy}A${rx},${ry} 0 0 1 ${cx + rx},${cy}A${rx},${ry} 0 0 1 ${cx - rx},${cy}Z`;
  switch (tag) {
    case "path":
      return readPath(attrs["d"] ?? "");
    case "rect": {
      const [x, y, w, h] = [n("x"), n("y"), n("width"), n("height")];
      const r = Math.min(n("rx") || n("ry"), w / 2, h / 2);
      if (!r) return readPath(`M${x},${y}h${w}v${h}h${-w}Z`);
      return readPath(`M${x + r},${y}h${w - 2 * r}a${r},${r} 0 0 1 ${r},${r}v${h - 2 * r}a${r},${r} 0 0 1 ${-r},${r}h${2 * r - w}a${r},${r} 0 0 1 ${-r},${-r}v${2 * r - h}a${r},${r} 0 0 1 ${r},${-r}Z`);
    }
    case "circle":
      return readPath(oval(n("cx"), n("cy"), n("r"), n("r")));
    case "ellipse":
      return readPath(oval(n("cx"), n("cy"), n("rx"), n("ry")));
    case "line":
      return readPath(`M${n("x1")},${n("y1")}L${n("x2")},${n("y2")}`);
    case "polyline":
    case "polygon":
      return readPath(`M${attrs["points"] ?? ""}${tag === "polygon" ? "Z" : ""}`);
    default:
      return null;
  }
}

const isPainted = (color: string | undefined): color is string => color !== undefined && color !== "none";

/** What an icon by a reader or an agent looks like once our pen has gone over its lines. */
export function inkIcon(source: string): string {
  const pen = new Pen(seedFrom(source));
  return marksOf(readIconFile(source))
    .flatMap(({ paths, paints }) => {
      const { fill = "#000", stroke, opacity } = paints;
      const color = [INK, MARKER].find((known) => known === fill.toLowerCase()) ?? PAPER;
      const body = isPainted(fill) ? paint(paths.map(dataOf).join(""), color) : "";
      const weight = ((Number.parseFloat(paints["stroke-width"] ?? "1") || 1) * 0.95) / NIB;
      const lines = isPainted(stroke) ? paths.map((path) => (path.isClosed ? outline(pen, path, null, { weight }) : connector(pen, path, { weight }))).join("") : "";
      return `<g${writeAttrs({ opacity: Number.parseFloat(opacity ?? "") || undefined })}>${body}${lines}</g>`;
    })
    .join("");
}

function dataOf(path: SubPath): string {
  const parts = path.segments.map((segment) => (segment.isLine ? `L${segment.end.map((v) => v.toFixed(2)).join(" ")}` : `C${segment.curve.map((v) => v.toFixed(2)).join(" ")}`));
  return `M${path.start.map((v) => v.toFixed(2)).join(" ")}${parts.join("")}${path.isClosed ? "Z" : ""}`;
}

function extent(marks: Mark[]) {
  const points: Point[] = marks.flatMap(({ paths }) => paths.flatMap(({ start, segments }) => [start, ...segments.flatMap((s): Point[] => (s.isLine ? [s.end] : curvePoints(s.curve)))]));
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}

/** Close enough: the end, and the middle of the control points, which the curve comes near. */
const curvePoints = (c: readonly number[]): Point[] => [[c[4]!, c[5]!], [(c[0]! + c[2]!) / 2, (c[1]! + c[3]!) / 2]];

/** One line per thing that makes an icon look foreign beside ours, each with its fix. */
export function iconProblems(source: string): string[] {
  const root = readIconFile(source);
  const marks = marksOf(root);
  const problems: string[] = [];
  if ((root.attrs["viewBox"] ?? "").trim().split(/[\s,]+/).join(" ") !== `0 0 ${ICON_SIZE} ${ICON_SIZE}`) problems.push(`Set viewBox="0 0 ${ICON_SIZE} ${ICON_SIZE}" on <svg> and draw inside it.`);
  const strange = new Set(marks.flatMap(({ paints }) => [paints["fill"] ?? "black", paints["stroke"] ?? "none"]).filter((color) => !COLORS.has(color.toLowerCase())));
  if (strange.size) problems.push(`Replace ${[...strange].join(", ")}: use ${INK} for lines, ${MARKER} for one accent, and fill="none" everywhere else.`);
  const stroked = marks.filter(({ paints }) => isPainted(paints["stroke"]));
  if (stroked.some(({ paints }) => { const width = Number.parseFloat(paints["stroke-width"] ?? "1"); return !(width >= LEAST_WIDTH && width <= MOST_WIDTH); }))
    problems.push(`Set stroke-width between ${LEAST_WIDTH} and ${MOST_WIDTH}. 2.4 matches the built-in icons.`);
  if (stroked.some(({ paints }) => paints["stroke-linecap"] !== "round" || paints["stroke-linejoin"] !== "round")) problems.push('Add stroke-linecap="round" stroke-linejoin="round".');
  if (!stroked.length) problems.push(`Draw it with lines: give the shapes stroke="${INK}".`);
  const strokes = stroked.flatMap(({ paths }) => paths).filter((path) => path.segments.some((segment) => size(sub(segmentEnd(segment), path.start)) > 0));
  if (strokes.length > MOST_STROKES) problems.push(`It has ${strokes.length} strokes. Keep it to ${MOST_STROKES} or fewer, so it reads at 28 pixels.`);
  const { left, top, right, bottom } = extent(marks);
  if (left < MARGIN || top < MARGIN || right > ICON_SIZE - MARGIN || bottom > ICON_SIZE - MARGIN) problems.push(`Something touches the edge. Keep every line between ${MARGIN + 1} and ${ICON_SIZE - MARGIN - 1}.`);
  return problems;
}
