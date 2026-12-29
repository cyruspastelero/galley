import { add, curve, endOf, mix, scale, size, sub, unit, type Curve, type Point } from "./pen.js";

export type Segment = { isLine: true; end: Point } | { isLine: false; curve: Curve };
export interface SubPath {
  start: Point;
  segments: Segment[];
  isClosed: boolean;
}

export const segmentEnd = (segment: Segment): Point => (segment.isLine ? segment.end : endOf(segment.curve));

const ARGUMENTS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi;

/** Reads SVG path data into lines and cubic curves in absolute coordinates. Null when it is not path data. */
export function readPath(d: string): SubPath[] | null {
  const paths: SubPath[] = [];
  let at: Point = [0, 0];
  let handle: Point | null = null;
  let current: SubPath | null = null;
  const open = (): SubPath => {
    if (!current) paths.push((current = { start: at, segments: [], isClosed: false }));
    return current;
  };
  for (const [, letter = "", rest = ""] of d.matchAll(/([a-z])([^a-df-z]*)/gi)) {
    const command = letter.toUpperCase();
    const amount = ARGUMENTS[command];
    if (amount === undefined) return null;
    const values = command === "A" ? arcNumbers(rest) : (rest.match(NUMBER) ?? []).map(Number);
    if (amount === 0) {
      const path = open();
      if (size(sub(at, path.start)) > 0.05) path.segments.push({ isLine: true, end: path.start });
      path.isClosed = true;
      at = path.start;
      current = null;
      continue;
    }
    if (!values.length || values.length % amount !== 0 || !values.every(Number.isFinite)) return null;
    for (let index = 0; index < values.length; index += amount) {
      const v = values.slice(index, index + amount);
      const base: Point = letter === command ? [0, 0] : at;
      const point = (i: number): Point => [base[0] + v[i]!, base[1] + v[i + 1]!];
      const from = at;
      const smooth: Point = handle ? sub(scale(at, 2), handle) : at;
      handle = null;
      if (command === "M" && index === 0) {
        at = point(0);
        current = null;
        continue;
      }
      const path = open();
      if (command === "M" || command === "L" || command === "H" || command === "V") {
        at = command === "H" ? [base[0] + v[0]!, at[1]] : command === "V" ? [at[0], base[1] + v[0]!] : point(0);
        path.segments.push({ isLine: true, end: at });
      } else if (command === "A") {
        at = point(5);
        path.segments.push(...arc(from, v, at).map((part) => ({ isLine: false as const, curve: part })));
      } else if (command === "C" || command === "S") {
        const second = point(command === "C" ? 2 : 0);
        at = point(command === "C" ? 4 : 2);
        path.segments.push({ isLine: false, curve: curve(command === "C" ? point(0) : smooth, second, at) });
        handle = second;
      } else {
        const middle: Point = command === "Q" ? point(0) : smooth;
        at = point(command === "Q" ? 2 : 0);
        path.segments.push({ isLine: false, curve: curve(mix(from, middle, 2 / 3), mix(at, middle, 2 / 3), at) });
        handle = middle;
      }
    }
  }
  return paths.filter((path) => path.segments.length);
}

/** The two flags of an arc may be written without anything between them. */
function arcNumbers(text: string): number[] {
  const values: number[] = [];
  let rest = text;
  while ((rest = rest.replace(/^[\s,]+/, ""))) {
    const isFlag = values.length % 7 === 3 || values.length % 7 === 4;
    const [match] = rest.match(isFlag ? /^[01]/ : new RegExp(`^${NUMBER.source}`, "i")) ?? [];
    if (match === undefined) return [Number.NaN];
    values.push(Number(match));
    rest = rest.slice(match.length);
  }
  return values;
}

/** SVG 2, appendix B.2.4: end points to centre, then one curve per quarter turn. */
function arc(from: Point, v: number[], to: Point): Curve[] {
  let rx = Math.abs(v[0]!);
  let ry = Math.abs(v[1]!);
  if (!rx || !ry || size(sub(from, to)) < 0.001) return [curve(from, to, to)];
  const angle = (v[2]! * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const half = scale(sub(from, to), 0.5);
  const x = cos * half[0] + sin * half[1];
  const y = cos * half[1] - sin * half[0];
  const grow = Math.max(1, Math.sqrt((x / rx) ** 2 + (y / ry) ** 2));
  rx *= grow;
  ry *= grow;
  const under = (rx * ry) ** 2 / ((rx * y) ** 2 + (ry * x) ** 2) - 1;
  const factor = Math.sqrt(Math.max(0, under)) * (v[3] === v[4] ? -1 : 1);
  const center: Point = [(factor * rx * y) / ry, (-factor * ry * x) / rx];
  const first = Math.atan2((y - center[1]) / ry, (x - center[0]) / rx);
  let turn = Math.atan2((-y - center[1]) / ry, (-x - center[0]) / rx) - first;
  if (v[4] && turn < 0) turn += 2 * Math.PI;
  if (!v[4] && turn > 0) turn -= 2 * Math.PI;
  const middle = scale(add(from, to), 0.5);
  const place = (px: number, py: number): Point =>
    add(middle, [cos * (center[0] + rx * px) - sin * (center[1] + ry * py), sin * (center[0] + rx * px) + cos * (center[1] + ry * py)]);
  const count = Math.max(1, Math.ceil(Math.abs(turn) / (Math.PI / 2) - 0.001));
  const step = turn / count;
  const k = (4 / 3) * Math.tan(step / 4);
  return Array.from({ length: count }, (_, index) => {
    const a = first + step * index;
    const b = a + step;
    return curve(
      place(Math.cos(a) - k * Math.sin(a), Math.sin(a) + k * Math.cos(a)),
      place(Math.cos(b) + k * Math.sin(b), Math.sin(b) - k * Math.cos(b)),
      place(Math.cos(b), Math.sin(b)),
    );
  });
}

/** Turns the tiny curves Mermaid puts on a polygon's corners back into corners. Null when a side is curved. */
export function polygonPoints({ start, segments, isClosed }: SubPath, largestCorner = 7): Point[] | null {
  if (!isClosed) return null;
  const points: Point[] = [];
  let at = start;
  for (const segment of segments) {
    const end = segmentEnd(segment);
    if (segment.isLine) points.push(at, end);
    else if (size(sub(end, at)) > largestCorner) return null;
    at = end;
  }
  // Each side is a pair of points. Neighbouring sides meet where their lines cross.
  const sides = points.length / 2;
  if (sides < 3) return null;
  return Array.from({ length: sides }, (_, index) => {
    const before = (index + sides - 1) % sides;
    return crossing(points[before * 2]!, points[before * 2 + 1]!, points[index * 2]!, points[index * 2 + 1]!);
  });
}

function crossing(a: Point, b: Point, c: Point, d: Point): Point {
  const one = sub(b, a);
  const two = sub(d, c);
  const area = one[0] * two[1] - one[1] * two[0];
  if (Math.abs(area) < 0.001) return b;
  const away = sub(c, a);
  return add(a, scale(one, (away[0] * two[1] - away[1] * two[0]) / area));
}

export function startDirection({ start, segments }: SubPath): Point {
  const first = segments[0]!;
  return unit(sub(first.isLine ? first.end : [first.curve[0], first.curve[1]], start));
}
