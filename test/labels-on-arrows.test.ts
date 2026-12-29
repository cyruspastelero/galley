import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { drawDiagram } from "../src/sketch/engine.js";
import { examples } from "../src/sketch/examples.js";
import { readPath, segmentEnd } from "../src/sketch/path.js";

type Point = [number, number];
interface Box { left: number; top: number; right: number; bottom: number }

/** Every line in a path's data, with its curves cut into short pieces. */
function linesOf(d: string): [Point, Point][] {
  return (readPath(d) ?? []).flatMap(({ start, segments }) => {
    let at: Point = [...start] as Point;
    return segments.flatMap((segment) => {
      const from = at;
      at = [...segmentEnd(segment)] as Point;
      if (segment.isLine) return [[from, at] as [Point, Point]];
      const c = segment.curve;
      const on = (t: number): Point => [0, 1].map((i) => (1 - t) ** 3 * from[i]! + 3 * (1 - t) ** 2 * t * c[i]! + 3 * (1 - t) * t ** 2 * c[i + 2]! + t ** 3 * c[i + 4]!) as Point;
      return Array.from({ length: 8 }, (_, i) => [on(i / 8), on((i + 1) / 8)] as [Point, Point]);
    });
  });
}

function distance([x, y]: Point, [[ax, ay], [bx, by]]: [Point, Point]): number {
  const [dx, dy] = [bx - ax, by - ay];
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

function isInside([x, y]: Point, lines: [Point, Point][]): boolean {
  return lines.filter(([[ax, ay], [bx, by]]) => ay > y !== by > y && x < ax + ((y - ay) / (by - ay)) * (bx - ax)).length % 2 === 1;
}

/** What is wrong with the words on the arrows of a finished drawing, as a person would see it. */
async function misplaced(code: string): Promise<string[]> {
  const page = new JSDOM((await drawDiagram(code)).svg, { contentType: "image/svg+xml" }).window.document;
  const pathsIn = (element: Element): string[] => [...element.querySelectorAll("path")].map((path) => path.getAttribute("d")!);
  const labels = [...page.querySelectorAll("g.edgeLabel[data-id]")].flatMap((label) => {
    const rect = label.querySelector("rect");
    if (!rect) return [];
    const [x, y, w, h] = ["x", "y", "width", "height"].map((name) => Number(rect.getAttribute(name))) as [number, number, number, number];
    return [{ id: label.getAttribute("data-id")!, text: label.textContent!, box: { left: x, top: y, right: x + w, bottom: y + h } satisfies Box }];
  });
  const boxes = [...page.querySelectorAll("g.node[data-id]")].map((node) => {
    const [dx = 0, dy = 0] = (/translate\(([-\d.]+)[ ,]+([-\d.]+)/.exec(node.getAttribute("transform") ?? "") ?? []).slice(1).map(Number);
    const lines = linesOf(pathsIn(node)[0] ?? "").map((line) => line.map(([x, y]) => [x + dx, y + dy]) as [Point, Point]);
    return { id: node.getAttribute("data-id")!, middle: [dx, dy] as Point, lines };
  });
  // Otherwise the check for covered boxes below would pass without looking at anything.
  if (/^flowchart/.test(code)) for (const { id, middle, lines } of boxes) expect(isInside(middle, lines), `the outline of ${id}`).toBe(true);
  const arrows = new Map([...page.querySelectorAll('g[data-ast^="e:"][data-id]')].map((arrow) => [arrow.getAttribute("data-id")!, pathsIn(arrow).flatMap(linesOf)]));
  return labels.flatMap(({ id, text, box }, index) => {
    const centre: Point = [(box.left + box.right) / 2, (box.top + box.bottom) / 2];
    const off = Math.min(...arrows.get(id)!.map((line) => distance(centre, line)));
    const spots = [0.02, 0.25, 0.5, 0.75, 0.98].flatMap((a) => [0.05, 0.5, 0.95].map((b): Point => [box.left + a * (box.right - box.left), box.top + b * (box.bottom - box.top)]));
    return [
      ...(off > 6 ? [`"${text}" is ${Math.round(off)} px off ${id}`] : []),
      ...boxes.filter(({ lines }) => spots.some((spot) => isInside(spot, lines))).map((other) => `"${text}" on ${id} covers the box ${other.id}`),
      ...labels.slice(index + 1).filter((other) => box.left < other.box.right && other.box.left < box.right && box.top < other.box.bottom && other.box.top < box.bottom).map((other) => `"${text}" on ${id} covers "${other.text}" on ${other.id}`),
    ];
  });
}

/** The same numbers every time, so a failure can be drawn again. */
function dice(seed: number): (sides: number) => number {
  let state = seed + 1;
  return (sides) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * sides);
  };
}

const DIRECTIONS = ["LR", "RL", "TD", "BT"];
const WORDS = ["Yes", "No", "Too late", "Not yet paid", "Over $100"];

/** Four to nine steps, up to half of them decisions, with ways back, answers of any length and sometimes a group. */
function madeUp(seed: number): string {
  const roll = dice(seed);
  const amount = 4 + roll(6);
  const name = (index: number): string => String.fromCharCode(65 + index);
  const lines = [`flowchart ${DIRECTIONS[seed % 4]}`];
  for (let index = 0; index < amount; index += 1) {
    const label = ["Check", "Receive event", "Queue the work", "Seen before", "Tell the customer"][roll(5)]!;
    const isDecision = index < amount - 1 && (index === 1 || roll(3) === 0);
    lines.push(isDecision ? `  ${name(index)}{${label}?}` : `  ${name(index)}[${label}]`);
    if (index === amount - 1) continue;
    if (!isDecision) lines.push(`  ${name(index)} --> ${name(index + 1)}`);
    const exits = isDecision ? 2 + roll(2) : 0;
    const targets = new Set([index + 1]);
    while (targets.size < Math.min(exits, amount - 1)) targets.add([roll(amount), Math.min(amount - 1, index + 1 + roll(3))].find((target) => target !== index) ?? index + 1);
    if (isDecision) [...targets].forEach((target, at) => lines.push(`  ${name(index)} -->|${WORDS[(at + roll(2) * 2) % WORDS.length]}| ${name(target)}`));
  }
  if (roll(4) === 0) lines.push("  subgraph G [A group]", `    ${name(1)}`, `    ${name(2)}`, "  end");
  return lines.join("\n");
}

describe("the words on an arrow sit on that arrow, clear of boxes and other words", () => {
  it("in a decision whose answer skips a step", async () => {
    expect(await misplaced("flowchart LR\nA[Receive event] --> B{Seen before?}\nB -->|No| C[Queue work]\nB -->|Yes| D[Return 200]\nC --> D")).toEqual([]);
  });

  it("in every example, whichever way it runs", async () => {
    for (const { kind, code } of examples) {
      const turned = /^flowchart/.test(code) ? DIRECTIONS.map((direction) => code.replace(/^flowchart \w+/, `flowchart ${direction}`)) : [code];
      for (const each of turned) expect(await misplaced(each), `${kind}, ${each.split("\n")[0]}`).toEqual([]);
    }
  });

  // One test for each direction, so that a busy computer has time for all of them.
  it.each(DIRECTIONS.map((direction, first) => [direction, first] as const))("in a hundred made-up %s flowcharts", async (_direction, first) => {
    const wrong: Record<string, string[]> = {};
    for (let seed = first; seed < 400; seed += DIRECTIONS.length) {
      const found = await misplaced(madeUp(seed));
      if (found.length) wrong[`${seed}\n${madeUp(seed)}`] = found;
    }
    expect(wrong).toEqual({});
  });
});
