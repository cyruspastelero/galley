import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { drawDiagram } from "../src/sketch/engine.js";
import { examples } from "../src/sketch/examples.js";
import { tidy, type FlowLayout, type XY } from "../src/sketch/layout.js";

const place = (x: number, y: number, width = 100, height = 40) => ({ x, y, width, height });
const none = { width: 0, height: 0 };
/** A decision above two boxes, the way Mermaid lays it out: both arrows start near its bottom corner. */
function decision(extra: Record<string, ReturnType<typeof place>> = {}): FlowLayout {
  return {
    layout: {
      width: 400, height: 300, direction: "TB", groups: new Map(),
      nodes: new Map(Object.entries({ ask: place(200, 60, 100, 100), yes: place(80, 260), no: place(320, 260), ...extra })),
      edges: new Map([
        ["y", { points: [{ x: 190, y: 105 }, { x: 190, y: 130 }, { x: 80, y: 130 }, { x: 80, y: 240 }] }],
        ["n", { points: [{ x: 210, y: 105 }, { x: 210, y: 130 }, { x: 320, y: 130 }, { x: 320, y: 240 }] }],
      ]),
    },
    flow: {
      nodes: [{ id: "ask", shape: "diam" }, { id: "yes", shape: "rect" }, { id: "no", shape: "rect" }],
      edges: [{ id: "y", source: "ask", target: "yes", label: none }, { id: "n", source: "ask", target: "no", label: none }],
      groups: [],
    },
  };
}
const starts = ({ layout }: FlowLayout): XY[] => [...layout.edges.values()].map(({ points }) => points[0]!);

describe("the ways out of a decision", () => {
  it("leave from corners of their own", () => {
    const flow = decision();
    tidy(flow, false);
    expect(starts(flow)).toEqual([{ x: 150, y: 60 }, { x: 250, y: 60 }]);
    expect(flow.layout.edges.get("y")!.points.at(-1)).toEqual({ x: 80, y: 240 });
  });

  it("start at one shared point when a box is in the way", () => {
    const flow = decision({ left: place(60, 60), right: place(340, 60) });
    tidy(flow, false);
    expect(starts(flow)).toEqual([{ x: 200, y: 105 }, { x: 200, y: 105 }]);
  });

  it("do not run through the words on another arrow", () => {
    const flow = decision({ start: place(60, -100), end: place(60, 200) });
    flow.layout.edges.set("long", { points: [{ x: 20, y: -80 }, { x: 20, y: 180 }], label: { x: 20, y: 60 } });
    flow.flow.edges.push({ id: "long", source: "start", target: "end", label: { width: 140, height: 16 } });
    tidy(flow, false);
    expect(flow.layout.edges.get("y")!.points[0]).toEqual({ x: 200, y: 105 });
  });
});

describe("lanes", () => {
  const boxes = async (code: string) => {
    const page = new JSDOM((await drawDiagram(code)).svg, { contentType: "image/svg+xml" }).window.document;
    return Object.fromEntries([...page.querySelectorAll(".node")].map((node) => [node.getAttribute("data-id"), /translate\(([\d.]+),([\d.]+)/.exec(node.getAttribute("transform")!)!.slice(1).map(Number) as [number, number]]));
  };

  it("are little taller than their boxes", async () => {
    const { height } = await drawDiagram(examples.find(({ kind }) => kind === "journey")!.code);
    expect(height).toBeLessThan(3 * 130);
  });

  it("put a step under the one that leads to it when nothing is in between", async () => {
    const at = await boxes("swimlane LR\nsubgraph One\nA\nend\nsubgraph Two\nB\nC\nend\nA --> B --> C");
    expect(at["B"]![0]).toBe(at["A"]![0]);
    expect(at["C"]![0]).toBeGreaterThan(at["B"]![0]);
    expect(at["C"]![1]).toBe(at["B"]![1]);
  });

  it("still draw when an arrow goes back to the start", async () => {
    const at = await boxes("swimlane LR\nsubgraph One\nA --> B --> C\nend\nsubgraph Two\nD\nend\nC --> A\nC --> D");
    expect(Object.keys(at).sort()).toEqual(["A", "B", "C", "D"]);
  });
});
