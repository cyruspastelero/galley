import type { Selection } from "./edit";

/** Something in the drawing that can be clicked, in the drawing's own coordinates. */
export interface Hit extends Selection {
  /** Lines of an arrow. */
  path?: string;
  box?: { x: number; y: number; width: number; height: number };
}
export interface Picture {
  src: string;
  width: number;
  height: number;
  hits: Hit[];
}

const SVG = "http://www.w3.org/2000/svg";
const OUTLINES = new Set(["g", "path", "rect", "circle", "ellipse", "line", "polygon", "polyline"]);
const SIZES = ["d", "x", "y", "width", "height", "r", "rx", "ry", "cx", "cy", "x1", "x2", "y1", "y2", "points", "transform", "data-id", "data-ast", "class"];

/** Diagram text can come from anyone, so only outlines get into the page, never the SVG itself. The reader sees it as an image. */
function outlinesOf(element: Element): SVGElement {
  const copy = document.createElementNS(SVG, element.localName === "svg" ? "svg" : element.localName);
  for (const name of element.localName === "svg" ? ["viewBox", "width", "height"] : SIZES) {
    const value = element.getAttribute(name);
    if (value !== null) copy.setAttribute(name, value);
  }
  for (const child of element.children) if (OUTLINES.has(child.localName)) copy.append(outlinesOf(child));
  return copy;
}

export function measure(svg: string): Picture {
  const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
  const [, , width = 0, height = 0] = root.getAttribute("viewBox")?.split(/[ ,]+/).map(Number) ?? [];
  const outlines = outlinesOf(root) as SVGSVGElement;
  outlines.setAttribute("width", String(width));
  outlines.setAttribute("height", String(height));
  outlines.setAttribute("aria-hidden", "true");
  outlines.setAttribute("style", "position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;max-width:none");
  document.body.append(outlines);
  try {
    return { src: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg), width, height, hits: hitsIn(outlines) };
  } finally {
    outlines.remove();
  }
}

function hitsIn(svg: SVGSVGElement): Hit[] {
  const origin = svg.getBoundingClientRect();
  const boxOf = (element: Element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x: x - origin.x, y: y - origin.y, width, height };
  };
  const all = (kind: Selection["kind"], selector: string) =>
    [...svg.querySelectorAll(selector)].map((element) => ({ kind, id: element.getAttribute("data-id") ?? "", element }));
  const labels = new Map([...svg.querySelectorAll(".edgeLabel[data-id]")].map((label) => [label.getAttribute("data-id"), label]));
  return [
    // Big groups first, so a group inside one lies on top of it.
    ...all("group", "g.cluster[data-id]")
      .map(({ kind, id, element }) => ({ kind, id, box: boxOf(element) }))
      .sort((a, b) => b.box.width * b.box.height - a.box.width * a.box.height),
    ...all("arrow", "g.edge[data-id]").map(({ kind, id, element }) => {
      const label = labels.get(id);
      const path = [...element.querySelectorAll("path")].map((line) => line.getAttribute("d")).join("");
      return { kind, id, path, ...(label && { box: boxOf(label) }) };
    }),
    ...all("box", "g.node[data-id]").map(({ kind, id, element }) => ({ kind, id, box: boxOf(element) })),
  ];
}
