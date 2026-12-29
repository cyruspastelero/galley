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
  for (const exit of exits) {
    const edge = layout.edges.get(exit.id);
    const start = edge?.points[0];
    const turn = edge?.points.findIndex((point) => Math.abs(point[across] - start![across]) > 1) ?? -1;
    // One that runs straight on has nothing to gain from another corner.
    if (!edge || turn < 1) continue;
    const goesTo = edge.points[turn]![across];
    const side = Math.sign(goesTo - centre);
    const [corner, bend] = [at(node[along], centre + side * reach), at(node[along], goesTo)];
    const isOutside = Math.abs(goesTo - centre) > reach + 8;
    if (isOutside && !taken.has(side) && isClear({ layout, flow }, [corner, bend, edge.points[turn]!], new Set([id, exit.target]), exit.id)) {
      edge.points = [corner, bend, ...edge.points.slice(turn + 1)];
      taken.add(side);
    } else {
      edge.points = edge.points.map((point, index) => (index < turn ? { ...point, [across]: centre } : point));
    }
  }
}

/** Whether a new path keeps off the other boxes, arrows and the words on them. */
function isClear({ layout, flow }: FlowLayout, path: XY[], own: Set<string>, edgeId: string): boolean {
  const legs = path.slice(1).map((point, index) => boxOf(path[index]!, point));
  const boxes = [...layout.nodes].filter(([id]) => !own.has(id)).map(([, { x, y, width, height }]) => ({ left: x - width / 2 - 8, right: x + width / 2 + 8, top: y - height / 2 - 8, bottom: y + height / 2 + 8 }));
  const lines = [...layout.edges].filter(([id]) => id !== edgeId).flatMap(([, { points }]) => points.slice(1).map((point, index) => boxOf(points[index]!, point)));
  const words = flow.edges.flatMap(({ id, label }) => {
    const at = id === edgeId ? undefined : layout.edges.get(id)?.label;
    return at && label ? [{ left: at.x - label.width / 2 - 8, right: at.x + label.width / 2 + 8, top: at.y - label.height / 2 - 8, bottom: at.y + label.height / 2 + 8 }] : [];
  });
  return legs.every((leg) => [...boxes, ...lines, ...words].every((box) => leg.right < box.left || leg.left > box.right || leg.bottom < box.top || leg.top > box.bottom));
}

const boxOf = (a: XY, b: XY) => ({ left: Math.min(a.x, b.x), right: Math.max(a.x, b.x), top: Math.min(a.y, b.y), bottom: Math.max(a.y, b.y) });
