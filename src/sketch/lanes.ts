import type { FlowLayout, Place, XY } from "./layout.js";

const COLUMN_GAP = 42;
const LANE_MARGIN = 22;
const SIDE_MARGIN = 26;
const EDGE = 8;
const EMPTY_LANE = 60;

interface Cell {
  node?: string;
  /** The arrows that run through it from side to side, and from top to bottom. */
  across: Link[];
  down: Link[];
}
interface Link {
  id: string;
  source: string;
  target: string;
  label: { width: number; height: number };
}
interface Route {
  across: [number, number][];
  down: [number, number][];
  /** Whether it leaves its box sideways, or up or down. */
  first: "across" | "down";
}

class Grid {
  private readonly cells = new Map<string, Cell>();
  readonly column = new Map<string, number>();
  readonly routes = new Map<string, Route>();
  constructor(private readonly laneOf: Map<string, number>) {}

  cell(lane: number, column: number): Cell {
    const key = `${lane},${column}`;
    if (!this.cells.has(key)) this.cells.set(key, { across: [], down: [] });
    return this.cells.get(key)!;
  }

  lane(node: string): number {
    return this.laneOf.get(node)!;
  }

  /** Puts a box in the first column where every arrow to it has a free way. */
  place(node: string, first: number, last: number, links: Link[]): boolean {
    for (let column = first; column <= last; column += 1) {
      const cell = this.cell(this.lane(node), column);
      if (cell.node !== undefined || cell.across.length || cell.down.length) continue;
      cell.node = node;
      this.column.set(node, column);
      if (this.connect(links)) return true;
      delete cell.node;
      this.column.delete(node);
    }
    return false;
  }

  /** Routes all of the arrows, or none. */
  connect(links: Link[]): boolean {
    const done: Link[] = [];
    for (const link of links) {
      const route = this.options(link).find((option) => this.isFree(option, link));
      if (!route) {
        for (const other of done) this.release(other);
        return false;
      }
      this.routes.set(link.id, route);
      for (const at of route.across) this.cell(...at).across.push(link);
      for (const at of route.down) this.cell(...at).down.push(link);
      done.push(link);
    }
    return true;
  }

  private release(link: Link): void {
    const route = this.routes.get(link.id)!;
    for (const at of route.across) this.cell(...at).across.pop();
    for (const at of route.down) this.cell(...at).down.pop();
    this.routes.delete(link.id);
  }

  private isFree({ across, down }: Route, link: Link): boolean {
    const isOther = (other: Link): boolean => other.source !== link.source && other.target !== link.target;
    return across.every((at) => this.cell(...at).node === undefined && !this.cell(...at).across.some(isOther)) && down.every((at) => this.cell(...at).node === undefined && !this.cell(...at).down.some(isOther));
  }

  private options({ source, target }: Link): Route[] {
    const [fromLane, toLane, from, to] = [this.lane(source), this.lane(target), this.column.get(source)!, this.column.get(target)!];
    const between = (a: number, b: number): number[] => Array.from({ length: Math.max(0, Math.abs(b - a) - 1) }, (_, index) => Math.min(a, b) + 1 + index);
    const row = (lane: number, columns: number[]): [number, number][] => columns.map((column) => [lane, column]);
    const stack = (column: number, lanes: number[]): [number, number][] => lanes.map((lane) => [lane, column]);
    if (from === to) return [{ across: [], down: stack(from, between(fromLane, toLane)), first: "down" }];
    if (fromLane === toLane) return [{ across: row(fromLane, between(from, to)), down: [], first: "across" }];
    return [
      { across: row(fromLane, [...between(from, to), to]), down: stack(to, [...between(fromLane, toLane), fromLane]), first: "across" },
      { across: row(toLane, [...between(from, to), from]), down: stack(from, [...between(fromLane, toLane), toLane]), first: "down" },
    ];
  }
}

/** Boxes in an order where each comes after the ones that lead to it, as far as loops allow. */
function inOrder(nodes: string[], links: Link[]): string[] {
  const order: string[] = [];
  const left = new Set(nodes);
  while (left.size) {
    const next = [...left].find((node) => links.every(({ source, target }) => target !== node || !left.has(source))) ?? [...left][0]!;
    left.delete(next);
    order.push(next);
  }
  return order;
}

/**
 * Lays lanes out on a grid: lanes no taller than their boxes need, and an arrow that goes straight down when it can.
 * False when an arrow finds no free way, and then Mermaid's own layout stays.
 */
export function layOutLanes({ layout, flow }: FlowLayout): boolean {
  const lanes = [...layout.groups].sort(([, a], [, b]) => a.y - b.y);
  const laneOf = new Map(flow.nodes.map(({ id, parent }) => [id, lanes.findIndex(([lane]) => lane === parent)]));
  const links: Link[] = flow.edges.map(({ id, source, target, label }) => ({ id, source, target, label }));
  const pairs = links.map(({ source, target }) => [source, target].sort().join("\n"));
  if (layout.direction !== "LR" || flow.groups.some(({ parent }) => parent) || [...laneOf.values()].includes(-1)) return false;
  if (new Set(pairs).size < pairs.length || links.some(({ source, target }) => source === target || !laneOf.has(source) || !laneOf.has(target))) return false;

  const grid = new Grid(laneOf);
  for (const node of inOrder([...laneOf.keys()], links)) {
    const before = links.filter(({ source, target }) => (target === node && grid.column.has(source)) || (source === node && grid.column.has(target)));
    const first = Math.max(0, ...before.filter(({ target }) => target === node).map(({ source }) => grid.column.get(source)! + (grid.lane(source) === grid.lane(node) ? 1 : 0)));
    if (!grid.place(node, first, laneOf.size + 1, before)) return false;
  }
  draw({ layout, flow }, lanes.map(([, lane]) => lane), grid, links);
  return true;
}

function draw({ layout, flow }: FlowLayout, lanes: FlowLayout["layout"]["groups"] extends Map<string, infer Lane> ? Lane[] : never, grid: Grid, links: Link[]): void {
  const columns = Math.max(...grid.column.values()) + 1;
  const widths = Array.from({ length: columns }, (_, column) => Math.max(0, ...[...grid.column].filter(([, at]) => at === column).map(([node]) => layout.nodes.get(node)!.width)));
  const gaps = widths.map((_, column) => Math.max(COLUMN_GAP, ...links.filter((link) => labelGap(grid, link) === column).map(({ label }) => label.width + 44)));
  const band = Math.max(...flow.groups.map(({ label }) => label.width)) + 32;
  const lefts: number[] = [];
  let x = EDGE + band + SIDE_MARGIN;
  widths.forEach((width, column) => {
    lefts.push(x);
    x += width + gaps[column]!;
  });
  const right = x - gaps.at(-1)! + SIDE_MARGIN;
  let top = EDGE;
  lanes.forEach((lane, index) => {
    const heights = [...grid.column.keys()].filter((node) => grid.lane(node) === index).map((node) => layout.nodes.get(node)!.height);
    const height = heights.length ? Math.max(...heights) + 2 * LANE_MARGIN : EMPTY_LANE;
    Object.assign(lane, { x: (EDGE + right) / 2, y: top + height / 2, width: right - EDGE, height, title: { x: EDGE + band / 2, y: top + height / 2 } });
    top += height;
  });
  for (const [node, column] of grid.column) Object.assign(layout.nodes.get(node)!, { x: lefts[column]! + widths[column]! / 2, y: lanes[grid.lane(node)]!.y });
  for (const link of links) {
    const [from, to] = [layout.nodes.get(link.source)!, layout.nodes.get(link.target)!];
    const isAcross = grid.routes.get(link.id)!.first === "across";
    const edge = layout.edges.get(link.id)!;
    edge.points = pointsOf(from, to, isAcross);
    const gap = labelGap(grid, link);
    if (link.label.width) edge.label = gap === null ? { x: edge.points[0]!.x, y: (edge.points[0]!.y + edge.points[1]!.y) / 2 } : { x: lefts[gap]! + widths[gap]! + gaps[gap]! / 2, y: isAcross ? from.y : to.y };
  }
  Object.assign(layout, { width: right + EDGE, height: top + EDGE });
}

/** The gap between columns where an arrow's words go, or null when it only goes up or down. */
function labelGap(grid: Grid, { source, target, id, label }: Link): number | null {
  const [from, to] = [grid.column.get(source)!, grid.column.get(target)!];
  if (from === to || !label.width) return null;
  const isForward = to > from;
  return grid.routes.get(id)!.first === "across" ? (isForward ? from : from - 1) : isForward ? to - 1 : to;
}

function pointsOf(from: Place, to: Place, isAcross: boolean): XY[] {
  const side = (place: Place, other: XY, along: "x" | "y"): XY => {
    const reach = (along === "x" ? place.width : place.height) / 2;
    return along === "x" ? { x: place.x + Math.sign(other.x - place.x) * reach, y: place.y } : { x: place.x, y: place.y + Math.sign(other.y - place.y) * reach };
  };
  if (from.x === to.x) return [side(from, to, "y"), side(to, from, "y")];
  if (from.y === to.y) return [side(from, to, "x"), side(to, from, "x")];
  return isAcross ? [side(from, to, "x"), { x: to.x, y: from.y }, side(to, from, "y")] : [side(from, to, "y"), { x: from.x, y: to.y }, side(to, from, "x")];
}
