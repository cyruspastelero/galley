import { escapeHtml } from "../core/escape.js";
import { INK, MARKER, PAPER, mix, outlineData, scale, size, strokeData, sub, unit, type Curve, type Ink, type Pen, type Point, type Stroke } from "./pen.js";
import { polygonPoints, segmentEnd, type SubPath } from "./path.js";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const paint = (d: string, fill: string, more = ""): string => `<path d="${d}" fill="${escapeHtml(fill)}"${more}/>`;

/** Paper first, then the pen, so a shape hides what runs behind it. */
export function shape(pen: Pen, strokes: Stroke[], fill: string | null, ink?: Ink): string {
  return (fill ? paint(outlineData(strokes), fill) : "") + strokes.map((stroke) => pen.trace(stroke, ink)).join("");
}

export function box(pen: Pen, { x, y, w, h }: Box, fill: string | null, ink?: Ink, reach = 1): string {
  return shape(pen, pen.edges(pen.corners(x, y, w, h), reach), fill, ink);
}

export function frame(pen: Pen, { x, y, w, h }: Box): string {
  return shape(pen, pen.edges(pen.corners(x, y, w, h), 0.55), null, { weight: 0.61 });
}

export function sticky(pen: Pen, { x, y, w, h }: Box): string {
  const [a, b, , d] = pen.corners(x, y, w, h);
  const r = Math.min(19, w * 0.26, h * 0.26);
  const right: Point = [x + w, y + h - r];
  const foot: Point = [x + w - r, y + h];
  const sides = pen.edges([a, b, right, foot, d], 0.38);
  const fold: Stroke = { start: right, curves: [[x + w - r * 0.42, y + h - r, x + w - r * 1.15, y + h - 1.1 * r, foot[0], foot[1]]] };
  return paint(outlineData(sides), MARKER, ' opacity="0.73"') + sides.map((side) => pen.trace(side)).join("") + pen.trace(fold, { weight: 0.82 });
}

export function phone(pen: Pen, { x, y, w, h }: Box): string {
  const bar = (from: number, to: number, down: number, weight: number): string =>
    pen.trace(pen.move([x + w * from, y + h * down], [x + w * to, y + h * down]), { weight });
  return shape(pen, pen.rounded(x, y, w, h, Math.min(w * 0.15, h * 0.1)), PAPER) + bar(0.41, 0.59, 0.068, 1.2) + bar(0.34, 0.66, 0.94, 1.25);
}

export const browserBar = ({ w, h }: Pick<Box, "w" | "h">): number => Math.min(h * 0.2, w * 0.16, 26);

export function browser(pen: Pen, { x, y, w, h }: Box): string {
  const bar = browserBar({ w, h });
  const dots = [0.5, 1, 1.5].map((at) => paint(strokeData(pen.oval(x + at * bar, y + bar / 2, bar * 0.09, bar * 0.095)), INK));
  return (
    shape(pen, pen.rounded(x, y, w, h, bar * 0.35), PAPER) +
    pen.trace(pen.move([x, y + bar], [x + w, y + bar]), { weight: 0.76 }) +
    dots.join("") +
    pen.trace(pen.move([x + bar * 2.2, y + bar / 2], [x + w - bar * 0.6, y + bar / 2]), { weight: 0.62 })
  );
}

/** Any other outline: straight-sided ones get one pull per side, curved ones follow the curve. */
export function outline(pen: Pen, path: SubPath, fill: string | null, ink?: Ink): string {
  const points = polygonPoints(path);
  if (points) return shape(pen, pen.edges(points, 0.63), fill, ink);
  const strokes = pulls(pen, path);
  return shape(pen, strokes, fill, ink);
}

/** The pen lifts at a sharp corner and carries on through a smooth one. */
function pulls(pen: Pen, path: SubPath): Stroke[] {
  const strokes: Stroke[] = [];
  let at = path.start;
  let heading: Point | null = null;
  for (const segment of path.segments) {
    const end = segmentEnd(segment);
    const part = segment.isLine ? pen.move(at, end).curves[0]! : segment.curve;
    const leaves = unit(sub([part[0], part[1]], at));
    const isSmooth = heading !== null && heading[0] * leaves[0] + heading[1] * leaves[1] > 0.8;
    const last = strokes.at(-1);
    if (last && isSmooth) last.curves.push(part);
    else strokes.push({ start: at, curves: [part] });
    heading = unit(sub(end, [part[2], part[3]]));
    at = end;
  }
  return strokes;
}

/** A connector is one pull from end to end, bends included. */
export function connector(pen: Pen, path: SubPath, ink: Ink = {}): string {
  let at = path.start;
  const curves = path.segments.map((segment): Curve => {
    const from = at;
    at = segmentEnd(segment);
    return segment.isLine ? pen.move(from, at).curves[0]! : segment.curve;
  });
  return pen.trace({ start: path.start, curves }, { weight: 0.83, ...ink });
}

/** The tip and the way it points, when three corners make an arrowhead. */
export function arrowhead(points: readonly Point[]): { tip: Point; back: Point } | null {
  if (points.length !== 3) return null;
  const candidates = points.map((tip, index) => {
    const others = points.filter((_, other) => other !== index) as [Point, Point];
    const lengths = others.map((other) => size(sub(tip, other))) as [number, number];
    return { tip, back: mix(others[0], others[1], 0.5), difference: Math.abs(lengths[0] - lengths[1]) };
  });
  return candidates.reduce((best, next) => (next.difference < best.difference ? next : best));
}

/** The head, and the last bit of line under it that Mermaid leaves out. */
export function arrow(pen: Pen, tip: Point, back: Point, { isOpen = false, color = INK } = {}): string {
  const direction = unit(sub(tip, back));
  if (isOpen) return pen.trace(pen.move(back, tip), { weight: 0.83, color }) + pen.openArrow(tip, direction, color);
  const tail = pen.trace(pen.move(sub(back, scale(direction, 2)), sub(tip, scale(direction, 6))), { weight: 0.83, color });
  return tail + pen.arrow(tip, direction, color);
}

export function boundsOf(path: SubPath): Box {
  const points = [path.start, ...path.segments.map(segmentEnd)];
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

