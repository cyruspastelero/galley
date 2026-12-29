/**
 * The Fineliner pen, ported from assets/sketch/kit.mjs. Numbers in, SVG path data out. Colours are the only words that
 * reach the markup from here, and they are escaped.
 */
import { escapeHtml } from "../core/escape.js";

export type Point = readonly [number, number];
/** A cubic curve: two control points and the end. */
export type Curve = readonly [number, number, number, number, number, number];
/** One pull of the pen: where it touches down, then its curves. */
export interface Stroke {
  start: Point;
  curves: Curve[];
}

export const INK = "#173651";
export const MARKER = "#ffd34b";
export const PAPER = "#ffffff";
/** Line width at rest. Pressure adds up to about as much again. */
export const NIB = 1.19;
const FLEX = 0.78;
const BOW = 1.15;
const TILT = 1.15;

export const add = (a: Point, b: Point): Point => [a[0] + b[0], a[1] + b[1]];
export const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
export const scale = (a: Point, by: number): Point => [a[0] * by, a[1] * by];
export const size = (a: Point): number => Math.hypot(a[0], a[1]);
export const unit = (a: Point): Point => scale(a, 1 / (size(a) || 1));
export const normal = (a: Point): Point => [-a[1], a[0]];
export const mix = (a: Point, b: Point, t: number): Point => add(a, scale(sub(b, a), t));
export const curve = (a: Point, b: Point, end: Point): Curve => [a[0], a[1], b[0], b[1], end[0], end[1]];
export const endOf = (c: Curve): Point => [c[4], c[5]];
export const lastPoint = (stroke: Stroke): Point => (stroke.curves.length ? endOf(stroke.curves.at(-1)!) : stroke.start);

export function number(value: number): number {
  if (!Number.isFinite(value)) throw new RangeError("Expected a finite SVG coordinate");
  return Number(value.toFixed(2)) + 0;
}
const coords = (...points: Point[]): string => points.map(([x, y]) => `${number(x)} ${number(y)}`).join(" ");
const curveData = (c: Curve): string => `C${c.map(number).join(" ")}`;

export function strokeData({ start, curves }: Stroke): string {
  return `M${coords(start)}${curves.map(curveData).join("")}`;
}

/** Strokes joined end to end into one closed outline, for the paper behind a shape. */
export function outlineData(strokes: Stroke[]): string {
  return `${strokes.map((stroke, index) => (index ? `L${strokeData(stroke).slice(1)}` : strokeData(stroke))).join("")}Z`;
}

/** The same text always gives the same seed, so a drawing never changes unless its diagram does. */
export function seedFrom(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  return hash >>> 0;
}

export interface Ink {
  weight?: number;
  color?: string;
  isDashed?: boolean;
}

export class Pen {
  /** `strength` makes every line of a drawing heavier, for one that will be shown smaller than it is. */
  constructor(
    private state: number,
    private readonly strength = 1,
  ) {}

  random(low: number, high: number): number {
    this.state = (Math.imul(1664525, this.state) + 1013904223) >>> 0;
    return low + ((high - low) * this.state) / 4294967296;
  }

  drift(amount: number): number {
    return this.random(-amount, amount);
  }

  /** A straight pull, with the slight bow a wrist gives it. */
  move(a: Point, b: Point): Stroke {
    const lift = scale(normal(unit(sub(b, a))), this.drift(BOW) * Math.min(1, size(sub(b, a)) / 55));
    return { start: a, curves: [curve(add(mix(a, b, 0.29), lift), add(mix(a, b, 0.72), lift), b)] };
  }

  /** The line itself, then a second contour that adds pressure on the way down and lifts off toward the tip. */
  trace(stroke: Stroke, { weight: asked = 1, color = INK, isDashed = false }: Ink = {}): string {
    const weight = asked * this.strength;
    const dash = isDashed ? ' stroke-dasharray="6 5 7 5"' : "";
    const line = `<path d="${strokeData(stroke)}" fill="none" stroke="${escapeHtml(color)}" stroke-width="${number(NIB * weight)}" stroke-linecap="round" stroke-linejoin="round"${dash}/>`;
    if (isDashed) return line;
    let start = stroke.start;
    let pressure = "";
    for (const part of stroke.curves) {
      const force = (NIB * 0.62 + FLEX * this.random(0.52, 1.12)) * weight;
      pressure += this.press(start, part, force);
      start = endOf(part);
    }
    return pressure ? `${line}<path d="${pressure}" fill="${escapeHtml(color)}"/>` : line;
  }

  private press(a: Point, part: Curve, width: number): string {
    const b: Point = [part[0], part[1]];
    const c: Point = [part[2], part[3]];
    const d = endOf(part);
    const start = scale(normal(unit(sub(b, a))), width);
    const end = scale(normal(unit(sub(d, c))), width * 0.41);
    return `M${coords(a)}C${coords(add(b, start), add(c, end), d)}C${coords(sub(c, end), sub(b, start), a)}Z`;
  }

  /** The corners of a box, none of them quite where a ruler would put it. */
  corners(x: number, y: number, w: number, h: number): [Point, Point, Point, Point] {
    const lean = (): number => this.drift(TILT) * Math.min(1, w / 35, h / 32);
    return [
      [x + lean(), y + lean()],
      [x + w + lean(), y + lean()],
      [x + w + lean(), y + h + lean()],
      [x + lean(), y + h + lean()],
    ];
  }

  /** One pull per side. Where two meet, the pen may run a little past the corner. */
  edges(points: readonly Point[], reach = 1): Stroke[] {
    return points.map((a, index) => {
      const b = points[(index + 1) % points.length]!;
      const direction = unit(sub(b, a));
      const over = (): number => this.random(-1, 3.7) * reach;
      return this.move(sub(a, scale(direction, over())), add(b, scale(direction, over())));
    });
  }

  rounded(x: number, y: number, w: number, h: number, radius: number): Stroke[] {
    let [a, b, c, d] = this.corners(x, y, w, h);
    const r = Math.min(radius, h / 2, w / 2);
    const isPill = r >= h / 2 - 0.01;
    // Both turns of a semicircle share a tangent at the widest point.
    if (isPill) {
      d = [a[0], a[1] + h];
      c = [b[0], b[1] + h];
    }
    const k = r * this.random(0.49, 0.63);
    const across = (from: Point, to: Point, side: number): Stroke => {
      const p = add(from, [side * r, 0]);
      const q = add(to, [-side * r, 0]);
      return {
        start: add(from, [0, r * side]),
        curves: [
          curve(add(from, [0, (r - k) * side]), add(from, [(r - k) * side, 0]), p),
          this.move(p, q).curves[0]!,
          curve(add(q, [k * side, 0]), add(to, [0, side * (r - k)]), add(to, [0, r * side])),
        ],
      };
    };
    const top = across(a, b, 1);
    const bottom = across(c, d, -1);
    if (isPill) return [top, bottom];
    return [top, this.move(lastPoint(top), bottom.start), bottom, this.move(lastPoint(bottom), top.start)];
  }

  oval(cx: number, cy: number, rx: number, ry: number): Stroke {
    const slant = this.drift(0.085) * ry;
    const k = this.random(0.51, 0.6);
    return {
      start: [cx - rx, cy + slant],
      curves: [
        [cx - rx, cy - ry * k, cx - rx * k, cy - ry, cx, cy - ry],
        [cx + rx * 0.6, cy - ry, cx + rx, cy - ry * 0.49, cx + rx, cy - slant],
        [cx + rx, cy + ry * k, cx + rx * 0.51, cy + ry, cx, cy + ry],
        [cx - rx * 0.6, cy + ry, cx - rx, cy + ry * 0.47, cx - rx, cy + slant - Math.min(1.4, ry * 0.1)],
      ],
    };
  }

  /** One pass of the highlighter. */
  swipe(x: number, y: number, w: number, h: number): string {
    const lift = Math.min(h * 0.19, 2.8) * this.random(0.45, 1.3);
    const d = `M${coords([x, y])}q${coords([w * 0.59, -lift], [w, -lift])}l${coords([-h * 0.19, h])}q${coords([-w * 0.6, -lift * 0.3], [-w, lift])}Z`;
    return `<path d="${d}" fill="${MARKER}" opacity="0.88"/>`;
  }

  /** `tangent` points the way the arrow flies. */
  arrow(tip: Point, tangent: Point, color = INK): string {
    const direction = unit(tangent);
    const at = (back: number, aside: number): Point => add(tip, add(scale(direction, -10 * back), scale(normal(direction), 10 * aside)));
    const start = at(1.04, -0.44);
    const head: Stroke = { start, curves: [curve(at(0.62, -0.23), at(0.2, -0.18), tip), curve(at(0.32, 0.11), at(0.55, 0.34), at(0.9, 0.48))] };
    const d = `${strokeData(head)}L${coords(at(0.75, 0.01))}Z`;
    return `<path d="${d}" fill="${escapeHtml(color)}" stroke="${escapeHtml(color)}" stroke-width="0.9" stroke-linejoin="round"/>`;
  }

  openArrow(tip: Point, tangent: Point, color = INK): string {
    const direction = unit(tangent);
    const at = (back: number, aside: number): Point => add(tip, add(scale(direction, -10 * back), scale(normal(direction), 10 * aside)));
    return this.trace(this.move(at(1.04, -0.44), tip), { weight: 0.85, color }) + this.trace(this.move(tip, at(0.9, 0.48)), { weight: 0.85, color });
  }
}
