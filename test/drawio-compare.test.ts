import { describe, expect, it } from "vitest";
import { compareDiagrams } from "../src/drawio/compare.js";
import { draftOf } from "../src/drawio/mermaid.js";
import { readDrawio } from "../src/drawio/read.js";
import { checkDiagram } from "../src/sketch/index.js";
import { arrow, box, model } from "./drawio-kit.js";
import { change, type Diagram, drawioOf, isAlike, KINDS, mermaidOf, randomDiagram, seeded } from "./random-diagram.js";

const at = (index: number) => ({ at: [index * 200, 0, 120, 60] as [number, number, number, number] });
const AB = [box("a", "Alpha", at(0)), box("b", "Beta", at(1))];
const lane = (id: string, words: string, x: number, more = ""): string => box(id, words, { style: "swimlane;html=1;", at: [x, 0, 300, 200], more });

async function compare(cells: string[] | string, code: string) {
  const [page] = readDrawio(Buffer.from(typeof cells === "string" ? cells : model(...cells)));
  const { drawing, findings } = await checkDiagram(code);
  if (!drawing?.tree) throw new Error(`${findings[0]?.message}\n${code}`);
  return compareDiagrams(page!, drawing.tree, code);
}
const joined = (words: string, link = `-->|"${words}"|`): string => `flowchart LR\n alpha[Alpha] ${link} beta[Beta]`;

describe("what a redrawn diagram says differently", () => {
  it.each([
    ["an operator", "x > 100", "x #lt; 100"],
    ["a sign", "+", "-"],
    ["a negation", "if approved", "if not approved"],
    ["a dropped negation", "if not approved", "if approved"],
    ["a dropped number", "wait 5 days", "wait days"],
    ["a unit", "5 MB", "5 mB"],
    ["a small raised number", "10² items", "102 items"],
    ["an accent", "año", "ano"],
    ["a dropped outcome", "payment failed", "payment"],
    ["a dropped limit", "refund only members", "refund members"],
    ["other words", "yes", "no"],
    ["no words", "yes", " "],
  ])("is a difference for %s on an arrow", async (_what, before, now) => {
    const found = await compare([...AB, arrow("e", "a", "b", before)], joined(now));
    expect(found.isSame).toBe(false);
    expect(found.rewordedArrows).toHaveLength(1);
  });

  it.each([["Delete the data", "Keep everything"], ["Under < 5", "Under #gt; 5"], ["Plan A", "Plan"], ["Approve the refund", "the refund"]])("is a difference for a box with the same id: %s, now %s", async (before, now) => {
    const cells = [box("a", before, at(0)), box("b", "Beta", at(1)), arrow("e", "a", "b")];
    const [page] = readDrawio(Buffer.from(model(...cells)));
    const found = await compare(cells, `flowchart LR\n ${page!.boxes[0]!.id}["${now}"] --> beta[Beta]`);
    expect(found).toMatchObject({ isSame: false, missingBoxes: [], addedBoxes: [] });
    expect(found.rewordedBoxes).toHaveLength(1);
  });

  it("is none for the same words without an article, which are still shown", async () => {
    const cells = [box("a", "Tell the customer", at(0)), box("b", "Beta", at(1)), arrow("e", "a", "b")];
    expect(await compare(cells, "flowchart LR\n tell[Tell customer] --> beta[beta]")).toMatchObject({ isSame: true, rewordedBoxes: [], shortened: ['"Tell the customer" is now "Tell customer"'] });
  });

  it.each([["---", ""], ["<-->", ""], ["-.->", ""], ["==>", ""], ["--x", ""], ["--o", ""], ["-->", "startArrow=classic;"], ["-->", "endArrow=none;"], ["-->", "dashed=1;"]])("is a difference for the line %s against the style '%s'", async (link, style) => {
    const found = await compare([...AB, arrow("e", "a", "b", "", `${style}html=1;`)], joined("", link));
    expect(found.isSame).toBe(false);
    expect(found.changedArrows).toHaveLength(1);
  });

  it("is a missing arrow for a link that cannot be seen", async () => {
    expect(await compare([...AB, arrow("e", "a", "b")], joined("", "~~~"))).toMatchObject({ isSame: false, missingArrows: ["Alpha -> Beta"] });
  });

  it("names the boxes that are in another group", async () => {
    const cells = [lane("s", "Sales", 0), lane("o", "Ops", 400), box("a", "Alpha", { parent: "s", at: [10, 40, 100, 40] }), box("b", "Beta", { parent: "o", at: [10, 40, 100, 40] }), arrow("e", "a", "b")];
    const code = (first: string, second: string): string => `flowchart LR\n subgraph sales [Sales]\n ${first}\n end\n subgraph ops [Ops]\n ${second}\n end\n alpha --> beta`;
    expect((await compare(cells, code("alpha[Alpha]", "beta[Beta]"))).isSame).toBe(true);
    expect(await compare(cells, code("beta[Beta]", "alpha[Alpha]"))).toMatchObject({ isSame: false, movedBoxes: ['Alpha is in "Ops", not in "Sales"', 'Beta is in "Sales", not in "Ops"'] });
    expect((await compare(cells, code("alpha[Alpha]\n beta[Beta]", "ops1[ ]"))).isSame).toBe(false);
  });
});

describe("what cannot be compared", () => {
  const same = joined("", "-->");
  it.each([
    ["an arrow with a loose end", [arrow("f", "b", "", "rejects", "html=1;", '<mxPoint x="900" y="900" as="targetPoint"/>')], /rejects/],
    ["an arrow that ends on another arrow", [arrow("f", "b", "e", "cancels")], /cancels/],
    ["loose text", [box("t", "Not used since May", { style: "text;html=1;", at: [900, 500, 100, 30] })], /Not used since May/],
    ["a hidden box", [box("h", "Refund money", { at: [900, 300, 100, 60], more: 'visible="0"' })], /Refund money/],
    ["a frame without words", [box("g", "", { style: "rounded=0;html=1;", at: [-20, -20, 160, 100] })], /without words/],
    ["how many in a data model", [arrow("f", "a", "b", "has", "startArrow=ERone;endArrow=ERmany;html=1;")], /one to many/],
    ["an end with its own meaning", [arrow("f", "b", "a", "stops", "endArrow=cross;html=1;")], /cross/],
    ["a shape without words", [box("x", "", { at: [900, 300, 20, 20] })], /no words/],
  ])("is never called the same, and is named: %s", async (_what, extra, reason) => {
    const more = extra.some((cell) => cell.includes("ERone")) ? "\n alpha ---|has| beta" : extra.some((cell) => cell.includes("cross")) ? "\n beta -->|stops| alpha" : "";
    const found = await compare([...AB, arrow("e", "a", "b"), ...extra], same + more);
    expect(found.isSame).toBeNull();
    expect(found.notCompared.join("\n")).toMatch(reason);
  });

  const inside = [lane("g", "Refunds", 900, 'collapsed="1"'), box("c", "Refund money", { parent: "g" }), box("d", "Tell bank", { parent: "g", at: [200, 0, 120, 60] }), arrow("h", "c", "d").replace('parent="1"', 'parent="g"')];
  it("names what is in a collapsed group, and compares it once it is drawn", async () => {
    const cells = [...AB, arrow("e", "a", "b"), ...inside];
    const left = await compare(cells, `${same}\n subgraph refunds [Refunds]\n end`);
    expect(left.isSame).toBeNull();
    expect(left.notCompared.join("\n")).toMatch(/Refund money[^]*Tell bank[^]*Refund money -> Tell bank/);
    const drawn = `${same}\n subgraph refunds [Refunds]\n refundMoney[Refund money] --> tellBank[Tell bank]\n end`;
    expect(await compare(cells, drawn)).toMatchObject({ isSame: true, notCompared: [] });
  });

  it("says when the new diagram hides a part, or puts one in two groups", async () => {
    expect((await compare([...AB, arrow("e", "a", "b")], `${same}\n style beta display:none`)).isSame).toBeNull();
    const cells = [lane("s", "Sales", 0), lane("o", "Ops", 400), box("a", "Alpha", { parent: "s", at: [10, 40, 100, 40] }), box("b", "Beta", { parent: "o", at: [10, 40, 100, 40] }), arrow("e", "a", "b")];
    const found = await compare(cells, "flowchart LR\n subgraph sales [Sales]\n alpha[Alpha]\n end\n subgraph ops [Ops]\n beta[Beta]\n alpha\n end\n alpha --> beta");
    expect(found.isSame).not.toBe(true);
  });
});

describe("diagrams made by chance", () => {
  const AMOUNT = 150;
  const check = async (original: Diagram, redrawn: Diagram, hasOwnNames: boolean) => {
    const code = mermaidOf(redrawn, hasOwnNames);
    return { code, found: await compare(drawioOf(original), code) };
  };

  it("are the same when nothing was changed, in Galley's draft and in somebody else's words for the boxes", async () => {
    for (let seed = 1; seed <= AMOUNT; seed += 1) {
      const diagram = randomDiagram(seeded(seed));
      const { code, found } = await check(diagram, diagram, seed % 2 === 0);
      expect(found, `seed ${seed}\n${code}`).toMatchObject({ isSame: true, notCompared: [] });
      const xml = drawioOf(diagram);
      const draft = draftOf(readDrawio(Buffer.from(xml))[0]!, "Draft").code!;
      expect((await compare(xml, draft)).isSame, `draft of seed ${seed}\n${draft}`).toBe(true);
    }
  }, 120_000);

  it.each(KINDS)("are never the same after one change: %s", async (kind) => {
    let changed = 0;
    for (let seed = 1; seed <= AMOUNT; seed += 1) {
      const random = seeded(seed * 7919);
      const diagram = randomDiagram(random);
      const other = change(diagram, kind, random);
      if (!other || isAlike(diagram, other)) continue;
      changed += 1;
      const { code, found } = await check(diagram, other, seed % 2 === 0);
      expect(found.isSame, `seed ${seed}, ${kind}\n${mermaidOf(diagram, false)}\n---\n${code}`).toBe(false);
    }
    expect(changed).toBeGreaterThan(AMOUNT / 5);
  }, 120_000);
});
