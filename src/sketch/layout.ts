import { layOutLanes } from "./lanes.js";

export interface XY {
  x: number;
  y: number;
}
export interface Place extends XY {
  width: number;
  height: number;
}
interface Edge {
  points: XY[];
  label?: XY;
}
/** The part of Mermaid's laid-out flowchart that we move things in. */
export interface FlowLayout {
  layout: {
    width: number;
    height: number;
    direction: string;
    nodes: Map<string, Place>;
    edges: Map<string, Edge>;
    groups: Map<string, Place & { title: XY }>;
  };
  flow: {
    nodes: { id: string; shape: string; parent?: string }[];
    edges: { id: string; source: string; target: string; label: { width: number; height: number } }[];
    groups: { id: string; parent?: string; label: { width: number } }[];
  };
}

/** Moves what a person would have drawn elsewhere: the lanes of a journey, and the ways out of a decision. */
export function tidy({ layout, flow }: FlowLayout, isSwimlane: boolean): void {
  if (isSwimlane) return void layOutLanes({ layout, flow });
  const decisions = new Set(flow.nodes.filter(({ shape }) => shape === "diam").map(({ id }) => id));
  for (const id of decisions) {
    const exits = flow.edges.filter(({ source, target }) => source === id && target !== id).map((edge) => ({ id: edge.id, target: edge.target }));
    if (exits.length > 1) spreadExits({ layout, flow }, id, exits);
  }
}

/** Each way out of a decision leaves from a corner of its own. Those that cannot share the corner they all face. */
function spreadExits({ layout, flow }: FlowLayout, id: string, exits: { id: string; target: string }[]): void {
  const node = layout.nodes.get(id);
  if (!node) return;
  // "Along" is the way the diagram runs, "across" the other. Swapping them lets one rule serve every direction.
  const isAcross = layout.direction === "LR" || layout.direction === "RL";
  const [along, across] = isAcross ? (["x", "y"] as const) : (["y", "x"] as const);
  const reach = (isAcross ? node.height : node.width) / 2;
  const at = (a: number, c: number): XY => (isAcross ? { x: a, y: c } : { x: c, y: a });
  const centre = node[across];
  const taken = new Set([...layout.edges.values()].flatMap(({ points }) => [points[0], points.at(-1)]).flatMap((end) => (end && Math.abs(end[along] - node[along]) < reach / 2 && Math.abs(Math.abs(end[across] - centre) - reach) < 2 ? [Math.sign(end[across] - centre)] : [])));
  const siblings = new Set(exits.map((exit) => exit.id));
  for (const exit of exits) {
    const edge = layout.edges.get(exit.id);
    const start = edge?.points[0];
    const turn = edge?.points.findIndex((point) => Math.abs(point[across] - start![across]) > 1) ?? -1;
    // One that runs straight on has nothing to gain from another corner.
    if (!edge || turn < 1) continue;
    const goesTo = edge.points[turn]![across];
    const side = Math.sign(goesTo - centre);
    const ends = new Set([id, exit.target]);
    const isOutside = Math.abs(goesTo - centre) > reach + 8;
    if (isOutside && !taken.has(side)) {
      const [corner, bend] = [at(node[along], centre + side * reach), at(node[along], goesTo)];
      const isMoved = move({ layout, flow }, exit.id, { points: [corner, bend, ...edge.points.slice(turn + 1)], changed: [corner, bend, edge.points[turn]!], ends, sharedWith: new Set([exit.id]) });
      if (isMoved) {
        taken.add(side);
        continue;
      }
    }
    // Arrows that share a start may run over each other until they part.
    const points = edge.points.map((point, index) => (index < turn ? { ...point, [across]: centre } : point));
    move({ layout, flow }, exit.id, { points, changed: points.slice(0, turn + 1), ends, sharedWith: siblings });
  }
}

interface NewRoute {
  points: XY[];
  /** The part that differs from the old route. */
  changed: XY[];
  /** The boxes it joins. */
  ends: Set<string>;
  /** Arrows it may run over. */
  sharedWith: Set<string>;
}

/** Gives an arrow a new route, with its words on it. When either would cover something, the arrow stays as it was. */
function move({ layout, flow }: FlowLayout, id: string, { points, changed, ends, sharedWith }: NewRoute): boolean {
  const edge = layout.edges.get(id)!;
  const words = wordsExcept({ layout, flow }, id);
  const lines = legsOf(layout, (other) => !sharedWith.has(other));
  const boxes = [...layout.nodes].filter(([node]) => !ends.has(node)).map(([, place]) => areaOf(place, place, GAP));
  const isClear = legs(changed).every((leg) => [...boxes, ...lines, ...words].every((area) => isApart(leg, area)));
  if (!isClear) return false;
  const size = flow.edges.find((other) => other.id === id)?.label;
  if (edge.label && size?.width) {
    const inTheWay = [...[...layout.nodes.values()].map((place) => areaOf(place, place, GAP)), ...legsOf(layout, (other) => other !== id), ...words];
    const label = labelOn(points, edge.label, size, inTheWay);
    if (!label) return false;
    edge.label = label;
  }
  edge.points = points;
  return true;
}

/** Where an arrow's words go on its new route: where they were if it still passes there, or else the nearest clear place. */
function labelOn(points: XY[], old: XY, size: { width: number; height: number }, inTheWay: Area[]): XY | null {
  const clamp = (value: number, a: number, b: number): number => Math.max(Math.min(a, b), Math.min(Math.max(a, b), value));
  const away = (spot: XY): number => Math.hypot(spot.x - old.x, spot.y - old.y);
  const spots = points.slice(1).flatMap((to, index) => {
    const from = points[index]!;
    return [{ x: clamp(old.x, from.x, to.x), y: clamp(old.y, from.y, to.y) }, { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }];
  });
  spots.sort((a, b) => away(a) - away(b));
  if (away(spots[0]!) < 1) return old;
  return spots.find((spot) => inTheWay.every((area) => isApart(areaOf(spot, size, GAP), area))) ?? null;
}

interface Area {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
/** Kept around boxes, and as wide as the white around the words on an arrow. */
const GAP = 8;
const areaOf = ({ x, y }: XY, { width, height }: { width: number; height: number }, gap = 0): Area => ({ left: x - width / 2 - gap, right: x + width / 2 + gap, top: y - height / 2 - gap, bottom: y + height / 2 + gap });
const isApart = (a: Area, b: Area): boolean => a.right < b.left || a.left > b.right || a.bottom < b.top || a.top > b.bottom;
/** The straight parts of a route. */
const legs = (points: XY[]): Area[] => points.slice(1).map((to, index) => {
  const from = points[index]!;
  return { left: Math.min(from.x, to.x), right: Math.max(from.x, to.x), top: Math.min(from.y, to.y), bottom: Math.max(from.y, to.y) };
});
const legsOf = (layout: FlowLayout["layout"], isWanted: (id: string) => boolean): Area[] => [...layout.edges].filter(([id]) => isWanted(id)).flatMap(([, { points }]) => legs(points));

function wordsExcept({ layout, flow }: FlowLayout, id: string): Area[] {
  return flow.edges.flatMap((edge) => {
    const at = edge.id === id ? undefined : layout.edges.get(edge.id)?.label;
    return at && edge.label.width ? [areaOf(at, edge.label, GAP)] : [];
  });
}
