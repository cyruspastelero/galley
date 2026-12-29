import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { compareDiagrams } from "../src/drawio/compare.js";
import { describePage } from "../src/drawio/describe.js";
import { openDrawio } from "../src/drawio/file.js";
import { draftOf } from "../src/drawio/mermaid.js";
import { readDrawio } from "../src/drawio/read.js";
import { checkDiagram } from "../src/sketch/index.js";
import { arrow, box, file, model, ORDERS, packed, page } from "./drawio-kit.js";

const read = (xml: string) => readDrawio(Buffer.from(xml));
const one = (...cells: string[]) => read(model(...cells))[0]!;

describe("reading a draw.io file", () => {
  it("lists boxes, groups, arrows and loose words", () => {
    const [main] = read(ORDERS);
    expect(main?.boxes.map(({ id, words, shape, group }) => [id, words, shape, group])).toEqual([
      ["orderPlaced", "Order placed", "start or end", null],
      ["inStock", "In stock?", "decision", null],
      ["pickItems", "Pick items", "box", "warehouse"],
      ["packShip", "Pack & ship", "box", "warehouse"],
      ["tellTheCustomer", "Tell the customer", "box", null],
      ["stockList", "Stock list", "database", null],
    ]);
    expect(main?.groups).toEqual([{ id: "warehouse", words: "Warehouse", kind: "lane", group: null }]);
    expect(main?.arrows.map(({ from, to, words, line }) => [from, to, words, line])).toEqual([
      ["orderPlaced", "inStock", "", "solid"],
      ["inStock", "pickItems", "Yes", "solid"],
      ["inStock", "tellTheCustomer", "No", "solid"],
      ["pickItems", "packShip", "", "solid"],
      ["inStock", "stockList", "looks up", "dashed"],
    ]);
    expect(main?.texts).toEqual([{ words: "Runs every day", group: null }]);
    expect(main?.problems).toEqual([]);
  });

  it("reads a small file on a computer that takes seconds to start", () => {
    const bytes = Buffer.from(ORDERS);
    const slow = Object.assign(Buffer.from(ORDERS), {
      subarray: (from?: number, to?: number) => {
        for (const start = performance.now(); performance.now() - start < 4500; );
        return bytes.subarray(from, to);
      },
    });
    expect(readDrawio(slow)[0]?.boxes).toHaveLength(6);
  });

  it("reads packed pages the same as plain ones", () => {
    const content = model(box("a", "100% déjà vu"));
    expect(read(file(page("One", packed(content))))).toEqual(read(file(page("One", content))));
  });

  it("reads the other pages when one is damaged, and says which", () => {
    const pages = read(file(page("Broken", "AAAA"), page("Good", model(box("a", "Here")))));
    expect(pages.map(({ name, boxes, problems }) => [name, boxes.length, problems.length])).toEqual([["Broken", 0, 1], ["Good", 1, 0]]);
  });

  it("turns HTML in labels into words, and runs none of it", () => {
    const words = '<div>First<script>globalThis.hacked=1</script></div><div>second <img src=x onerror="globalThis.hacked=1">&lt;third&gt;</div>';
    expect(one(box("a", words)).boxes[0]?.words).toBe("First second <third>");
    expect(globalThis).not.toHaveProperty("hacked");
  });

  it("finds words on an arrow that are a part of their own", () => {
    const label = '<mxCell id="l" value="retries" style="edgeLabel;html=1;" vertex="1" connectable="0" parent="e"><mxGeometry x="-0.2" relative="1" as="geometry"/></mxCell>';
    expect(one(box("a", "Queue"), box("b", "Worker", { at: [300, 0, 100, 60] }), arrow("e", "a", "b"), label).arrows[0]?.words).toBe("retries");
  });

  it("follows the arrow heads, not the order in the file", () => {
    const boxes = [box("a", "Api"), box("b", "Store", { at: [300, 0, 100, 60] })];
    const headed = (style: string) => one(...boxes, arrow("e", "a", "b", "", style)).arrows[0];
    expect(headed("startArrow=classic;endArrow=none;")).toMatchObject({ from: "store", to: "api", heads: "end" });
    expect(headed("startArrow=classic;endArrow=classic;")).toMatchObject({ from: "api", to: "store", heads: "both" });
    expect(headed("endArrow=none;")).toMatchObject({ from: "api", to: "store", heads: "none" });
  });

  it("says what a loose arrow end almost touches, and that it is loose", () => {
    const points = '<mxPoint x="125" y="30" as="sourcePoint"/><mxPoint x="900" y="900" as="targetPoint"/>';
    const { arrows, problems } = one(box("a", "Api"), arrow("e", "", "", "calls", "", points));
    expect(arrows[0]).toMatchObject({ from: null, nearFrom: "api", to: null, words: "calls" });
    expect(arrows[0]?.nearTo).toBeUndefined();
    expect(problems.join()).toMatch(/not attached/);
  });

  it("reports arrows that lead to a part that is not there", () => {
    const { arrows, problems } = one(box("a", "Api"), arrow("e", "a", "gone"));
    expect(arrows[0]).toMatchObject({ from: "api", to: null });
    expect(problems.join()).toMatch(/not in the file/);
  });

  it("reads parts whose number is used twice, and says which", () => {
    const { boxes, arrows, problems } = one(box("a", "Order is packed"), box("b", "Address check", { at: [300, 0, 100, 60] }), box("c", "Label", { at: [600, 0, 100, 60] }), arrow("e", "b", "c"), arrow("e", "a", "b"));
    expect(boxes).toHaveLength(3);
    expect(arrows.map(({ from, to }) => [from, to])).toEqual([["addressCheck", "label"], ["orderIsPacked", "addressCheck"]]);
    expect(problems).toEqual([expect.stringMatching(/^1 part has .*Order is packed -> Address check/)]);
  });

  it("warns that arrows may belong to either of two boxes with one number", () => {
    const { boxes, problems } = one(box("a", "First"), box("a", "Second", { at: [300, 0, 100, 60] }), box("b", "Next", { at: [600, 0, 100, 60] }), arrow("e", "a", "b"));
    expect(boxes.map(({ words }) => words)).toEqual(["First", "Second", "Next"]);
    expect(problems.join()).toMatch(/Second.*first one/);
  });

  it("sees a group in boxes that only lie on a bigger one", () => {
    const { boxes, groups } = one(box("big", "Cloud account", { at: [0, 0, 500, 300] }), box("a", "Service", { at: [50, 50, 100, 60] }));
    expect(groups).toEqual([{ id: "cloudAccount", words: "Cloud account", kind: "group", group: null, isByPosition: true }]);
    expect(boxes).toMatchObject([{ id: "service", group: "cloudAccount" }]);
  });

  it("reads a table as one box with rows, and arrows that start at a row", () => {
    const list = "swimlane;childLayout=stackLayout;html=1;";
    const row = "text;html=1;";
    const { boxes, arrows } = one(
      box("t", "Customer", { style: list, at: [0, 0, 160, 90] }),
      box("r1", "id: number", { style: row, parent: "t", at: [0, 30, 160, 30] }),
      box("r2", "email: text", { style: row, parent: "t", at: [0, 60, 160, 30] }),
      box("o", "Order", { style: list, at: [400, 0, 160, 60] }),
      box("r3", "customer id", { style: row, parent: "o", at: [0, 30, 160, 30] }),
      arrow("e", "r1", "r3", "", "startArrow=ERmandOne;endArrow=ERzeroToMany;"),
    );
    expect(boxes).toMatchObject([{ id: "customer", rows: ["id: number", "email: text"] }, { id: "order", rows: ["customer id"] }]);
    expect(arrows).toMatchObject([{ from: "customer", fromRow: "id: number", to: "order", toRow: "customer id", marks: "exactly one to zero or more" }]);
  });

  it("reads an entity table made of rows and cells", () => {
    const { boxes } = one(
      box("t", "Refund", { style: "shape=table;childLayout=tableLayout;", at: [0, 0, 180, 60] }),
      box("r", "", { style: "shape=tableRow;", parent: "t", at: [0, 30, 180, 30] }),
      box("c1", "PK", { style: "shape=partialRectangle;", parent: "r", at: [0, 0, 30, 30] }),
      box("c2", "refund_id", { style: "shape=partialRectangle;", parent: "r", at: [30, 0, 150, 30] }),
    );
    expect(boxes).toMatchObject([{ words: "Refund", shape: "table", rows: ["PK refund_id"] }]);
  });

  it("fills in placeholders and keeps links", () => {
    const wrapped = '<UserObject id="a" label="%team% service" team="Billing" link="https://example.com/x" placeholders="1"><mxCell style="html=1;" vertex="1" parent="1"><mxGeometry width="100" height="40" as="geometry"/></mxCell></UserObject>';
    expect(one(wrapped).boxes).toMatchObject([{ words: "Billing service", link: "https://example.com/x" }]);
  });

  it("marks what is hidden, and names layers when there are several", () => {
    const layer = '<mxCell id="2" value="Old idea" parent="0" visible="0"/>';
    const { boxes } = one(box("a", "Now"), layer, box("b", "Before", { parent: "2" }));
    expect(boxes[0]?.isHidden).toBeUndefined();
    expect(boxes[1]).toMatchObject({ isHidden: true, layer: "Old idea" });
  });
});

describe("a hostile draw.io file", () => {
  it.each([
    ["entities", '<!DOCTYPE x [<!ENTITY a "b">]><mxfile><diagram>&a;</diagram></mxfile>', /document type/],
    ["something else", "<html></html>", /not a draw\.io file/],
    ["no XML", "hello", /not a draw\.io file/],
    ["an open element", "<mxfile><diagram>", /./],
  ])("is refused for %s", (_name, xml, message) => {
    expect(() => read(xml)).toThrow(message);
  });

  it("cannot unpack to more than fits", () => {
    const bomb = deflateRawSync(Buffer.alloc(200 * 1024 * 1024, 97)).toString("base64");
    expect(read(file(page("Bomb", bomb)))[0]?.problems.join()).toMatch(/too large/);
  });

  it("also refuses entities inside a packed page", () => {
    expect(read(file(page("Main", packed(`<!DOCTYPE x>${model()}`))))[0]?.problems.join()).toMatch(/document type/);
  });

  it("survives parts that are inside each other", () => {
    const { boxes, problems } = one(box("a", "One", { parent: "b" }), box("b", "Two", { parent: "a" }), box("c", "Self", { parent: "c" }), arrow("e", "e", "a"));
    expect(boxes.length).toBeGreaterThan(0);
    expect(problems.join()).toMatch(/inside each other/);
  });

  it("does not mix up parts named like something in JavaScript", () => {
    const page = one(box("__proto__", "One", { style: "__proto__=x;constructor=1;" }), box("constructor", "constructor"), arrow("e", "__proto__", "constructor"));
    expect(page.arrows).toMatchObject([{ from: "one", to: "constructor" }]);
  });

  it("reads thousands of parts in a moment, and says when it stops", () => {
    const many = Array.from({ length: 25_000 }, (_, index) => box(`n${index}`, `<b>Box</b> ${index}`, { at: [(index % 200) * 150, Math.floor(index / 200) * 80, 120, 60] }));
    const start = performance.now();
    const { boxes, problems } = one(...many);
    expect(boxes.length).toBeGreaterThan(19_000);
    expect(problems.join()).toMatch(/left out/);
    expect(performance.now() - start).toBeLessThan(20_000);
  });
});

it("reads thousands of loose arrows and deep groups in a moment", () => {
  const boxes = Array.from({ length: 9000 }, (_, index) => box(`n${index}`, `Box ${index}`, { at: [index * 150, 0, 120, 60], parent: index && index % 150 ? `n${index - 1}` : "1" }));
  const arrows = Array.from({ length: 9000 }, (_, index) => arrow(`e${index}`, "", "", "x", "", `<mxPoint x="${index * 100}" y="70" as="sourcePoint"/><mxPoint x="${index * 90}" y="-5" as="targetPoint"/>`));
  const page = one(...boxes, ...arrows);
  expect(page.arrows).toHaveLength(9000);
  expect(draftOf(page, "Big")).toMatchObject({ code: null, reason: expect.stringMatching(/too many/) as string });
});

describe("the first Mermaid draft", () => {
  const codeOf = (xml: string): string => draftOf(read(xml)[0]!, "Orders").code ?? "";

  it("has the boxes, the group and the arrows of the original", () => {
    expect(codeOf(ORDERS)).toBe(`flowchart LR
  accTitle: Orders
  orderPlaced([Order placed])
  inStock{"In stock?"}
  tellTheCustomer[Tell the customer]
  stockList[(Stock list)]
  subgraph warehouse [Warehouse]
    pickItems[Pick items]
    packShip["Pack #amp; ship"]
  end
  orderPlaced --> inStock
  inStock -->|Yes| pickItems
  inStock -->|No| tellTheCustomer
  pickItems --> packShip
  inStock -.->|looks up| stockList`);
  });

  it.each([
    ["words Mermaid would trip over", [box("a", 'end "of" [day] {x} | `#1`; <b>&lt;i&gt;</b>'), box("b", "sketch:lock %% end", { at: [300, 0, 100, 60] }), arrow("e", "a", "b", 'say "hi" | [ok]')]],
    ["every shape", ["rhombus", "ellipse", "shape=cylinder3", "shape=document", "shape=process", "shape=hexagon", "shape=parallelogram", "shape=umlActor", "shape=cloud", "doubleEllipse", "rounded=1", "shape=mxgraph.aws4.resourceIcon;resIcon=mxgraph.aws4.lambda"].flatMap((style, index) => [box(`n${index}`, `Step (${index})`, { style: `${style};`, at: [0, index * 100, 100, 60] }), ...(index ? [arrow(`e${index}`, `n${index - 1}`, `n${index}`)] : [])])],
    ["other alphabets", [box("a", "注文"), box("b", "発送 / 返品", { at: [300, 0, 100, 60] }), arrow("e", "a", "b", "はい")]],
  ])("can be drawn with %s", async (_name, cells) => {
    const { drawing, findings } = await checkDiagram(codeOf(model(...cells)));
    expect(findings.filter(({ level }) => level === "error")).toEqual([]);
    expect(drawing).not.toBeNull();
  });

  it("can be drawn when an arrow leads from a group to its own box", async () => {
    const code = codeOf(model(box("g", "Group", { style: "swimlane;", at: [0, 0, 400, 200] }), box("a", "Inside", { parent: "g" }), box("b", "Next", { at: [600, 0, 100, 60] }), arrow("1x", "g", "a"), arrow("2x", "g", "b")));
    expect((await checkDiagram(code)).drawing).not.toBeNull();
  });

  it("is not made for a data model, and says why", () => {
    const rows = "swimlane;childLayout=stackLayout;";
    const page = one(box("t", "Customer", { style: rows }), box("r", "id", { style: "text;", parent: "t" }), box("o", "Order"), arrow("e", "t", "o"));
    expect(draftOf(page, "Data")).toMatchObject({ code: null, reason: expect.stringMatching(/table/) as string });
  });
});

describe("comparing a redrawn diagram", () => {
  const original = () => read(ORDERS)[0]!;
  const draft = () => draftOf(original(), "Orders").code!;
  const compare = async (code: string) => compareDiagrams(original(), (await checkDiagram(code)).drawing!.tree!, code);

  it("finds nothing when all of it is there", async () => {
    const isLoose = /Runs every day/;
    expect(await compare(draft())).toMatchObject({ isSame: null, notCompared: [expect.stringMatching(isLoose)] });
    expect(await compare(`${draft()}\n  note[Runs every day]`)).toMatchObject({ isSame: true, notCompared: [] });
  });

  it("names the box and the arrow that went missing", async () => {
    const code = draft().replace("  tellTheCustomer[Tell the customer]\n", "").replace("  inStock -->|No| tellTheCustomer\n", "");
    expect(await compare(code)).toMatchObject({ isSame: false, missingBoxes: ["Tell the customer"], missingArrows: ['In stock? -> Tell the customer "No"'], addedBoxes: [], addedArrows: [] });
  });

  it("names what nobody drew before, and an arrow that turned around", async () => {
    const code = `${draft().replace("pickItems --> packShip", "packShip --> pickItems")}\n  packShip --> invoice[Send invoice]`;
    const found = await compare(code);
    expect(found.addedBoxes).toEqual(["Send invoice"]);
    expect(found.missingArrows).toEqual(["Pick items -> Pack & ship"]);
    expect(found.addedArrows).toEqual(["Pack & ship -> Pick items", "Pack & ship -> Send invoice"]);
  });

  it("notices Yes and No that changed places", async () => {
    const code = draft().replace("|Yes|", "|x|").replace("|No|", "|Yes|").replace("|x|", "|No|");
    expect((await compare(code)).rewordedArrows).toHaveLength(2);
  });

  it("follows a box with shorter words and another name", async () => {
    const code = draft().replaceAll("tellTheCustomer", "tell").replace("[Tell the customer]", "[sketch:email Tell customer]");
    expect(await compare(code)).toMatchObject({ missingBoxes: [], addedBoxes: [], missingArrows: [], rewordedBoxes: [], shortened: ['"Tell the customer" is now "Tell customer"'] });
  });
});

it("prints a page in words an agent can check against", () => {
  const text = describePage(read(ORDERS)[0]!);
  for (const part of ["6 boxes", 'inStock', '"In stock?"', "decision", 'inStock -> tellTheCustomer  "No"', "dashed", "Runs every day", "in warehouse"]) expect(text).toContain(part);
});

it("keeps the limit on the size of a file", () => {
  expect(() => openDrawio(Buffer.alloc(11 * 1024 * 1024))).toThrow(/10 MB/);
});
