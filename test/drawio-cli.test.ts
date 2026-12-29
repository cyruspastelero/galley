import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { diagrams } from "../src/cli/diagrams.js";
import { PageLinks } from "../src/confluence/links.js";
import { arrow, box, file, model, ORDERS, packed, page } from "./drawio-kit.js";

let root: string;
let printed: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "galley-diagrams-")));
  await mkdir(join(root, "assets"));
  await writeFile(join(root, "assets/orders.drawio"), ORDERS);
  await writeFile(join(root, "orders.md"), "# Orders\n\n{kept:drawio macro}\n");
  printed = "";
  vi.spyOn(process.stdout, "write").mockImplementation((text) => ((printed += String(text)), true));
});
afterEach(async () => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  await rm(root, { recursive: true });
});

const link = { pageId: "200", spaceId: "7", site: "acme.atlassian.net", url: "", version: 1, hash: "x" };
const run = async (path: string, against?: string, page?: string) => {
  printed = "";
  await diagrams(join(root, path), { against: against === undefined ? undefined : join(root, against), page, isJson: true });
  return JSON.parse(printed) as { ok: boolean; isSame?: boolean | null; diagrams: { name: string; file: string | null; problem: string; pages: { boxes: unknown[]; draft: { code: string }; comparison?: { isSame: boolean | null; missingBoxes: string[]; line: number } }[] }[] };
};

describe("galley diagrams", () => {
  it("prints what a file holds, with a draft", async () => {
    await diagrams(join(root, "assets/orders.drawio"), { against: undefined, page: undefined, isJson: false });
    for (const part of ['Page "Main": 6 boxes, 1 group, 5 arrows', "inStock -> tellTheCustomer", "flowchart LR", "accTitle: orders"]) expect(printed).toContain(part);
  });

  it("finds the diagrams that an import saved for a doc", async () => {
    await new PageLinks(root).set("orders.md", {
      ...link,
      diagrams: [
        { name: "Orders", file: join(root, "assets/orders.drawio"), preview: null, problem: "" },
        { name: "Old", file: null, preview: null, problem: "Its source is not attached to the page." },
      ],
    });
    const found = await run("orders.md");
    expect(found.ok).toBe(false);
    expect(found.diagrams.map(({ name, pages, problem }) => [name, pages.length, problem])).toEqual([["Orders", 1, ""], ["Old", 0, "Its source is not attached to the page."]]);
    expect(process.exitCode).toBe(1);
  });

  it("finds the ones a doc links to", async () => {
    await writeFile(join(root, "orders.md"), "# Orders\n\nThe old one is [here](assets/orders.drawio).\n");
    expect((await run("orders.md")).diagrams).toHaveLength(1);
  });

  it("reads only the page that was asked for", async () => {
    const tables = page("Data", model(box("t", "Item", { style: "swimlane;childLayout=stackLayout;" }), box("r", "id", { style: "text;", parent: "t" })));
    await writeFile(join(root, "two.drawio"), ORDERS.replace("</mxfile>", `${tables}</mxfile>`));
    await writeFile(join(root, "orders.mmd"), (await run("assets/orders.drawio")).diagrams[0]!.pages[0]!.draft.code);
    expect((await run("two.drawio", undefined, "Data")).diagrams[0]?.pages).toMatchObject([{ name: "Data" }]);
    await expect(run("two.drawio", undefined, "Nope")).rejects.toThrow(/Main, Data/);
    const both = await run("two.drawio", "orders.mmd");
    expect(both).toMatchObject({ ok: false, isSame: null });
    expect(both.diagrams[0]?.pages[1]?.comparison).toBeUndefined();
  });

  it("prints files the way they were typed, and the next step for a doc with the old macro", async () => {
    await new PageLinks(root).set("orders.md", { ...link, diagrams: [{ name: "Orders", file: join(root, "assets/orders.drawio"), preview: null, problem: "" }] });
    vi.spyOn(process, "cwd").mockReturnValue(root);
    await diagrams("./assets/orders.drawio", { against: undefined, page: undefined, isJson: false });
    expect(printed).toContain('draw.io "orders"  ./assets/orders.drawio\n');
    expect(printed).not.toContain("--against");
    printed = "";
    await diagrams("orders.md", { against: undefined, page: undefined, isJson: false });
    expect(printed).toContain('draw.io "Orders"  assets/orders.drawio\n');
    expect(printed.trim().split("\n").at(-1)).toMatch(/^Next: redraw .*galley diagrams orders\.md --against orders\.md$/);
    expect(printed).not.toContain(root);
  });

  it("says when a doc has none", async () => {
    await writeFile(join(root, "empty.md"), "# Empty\n");
    await expect(run("empty.md")).rejects.toThrow(/no draw\.io diagram/);
  });

  it("compares with the redrawn diagram that has most of the same boxes", async () => {
    const { code } = (await run("assets/orders.drawio")).diagrams[0]!.pages[0]!.draft;
    const other = "```mermaid\nflowchart LR\n  accTitle: Other\n  x[Something] --> y[Else]\n```";
    await writeFile(join(root, "orders.md"), `# Orders\n\n${other}\n\n\`\`\`mermaid\n${code}\n\`\`\`\n`);
    const same = await run("assets/orders.drawio", "orders.md");
    // The loose text of the original is not in it.
    expect(same).toMatchObject({ ok: false, isSame: null, diagrams: [{ pages: [{ comparison: { isSame: null, line: 10 } }] }] });
    await writeFile(join(root, "orders.mmd"), code.replace(/.*tellTheCustomer.*\n/g, ""));
    expect(await run("assets/orders.drawio", "orders.mmd")).toMatchObject({ ok: false, diagrams: [{ pages: [{ comparison: { missingBoxes: ["Tell the customer"] } }] }] });
    expect(process.exitCode).toBe(1);
  });

  describe("with a redrawn diagram", () => {
    const good = model(box("a", "Alpha"), box("b", "Beta", { at: [200, 0, 120, 60] }), arrow("e", "a", "b"));
    const tables = model(box("t", "Item", { style: "swimlane;childLayout=stackLayout;" }), box("r", "id", { style: "text;", parent: "t" }), box("o", "Order", { at: [400, 0, 100, 60] }), arrow("e", "t", "o"));
    const calls = model(box("a", "Shop", { style: "shape=umlLifeline;" }), box("b", "Bank", { style: "shape=umlLifeline;", at: [300, 0, 100, 300] }), arrow("e", "a", "b", "pay"));
    const outcome = async (against: string, ...pages: string[]) => {
      await writeFile(join(root, "f.drawio"), file(...pages));
      await writeFile(join(root, "new.mmd"), against);
      process.exitCode = undefined;
      const { ok, isSame } = await run("f.drawio", "new.mmd");
      const exit = process.exitCode ?? 0;
      printed = "";
      await diagrams(join(root, "f.drawio"), { against: join(root, "new.mmd"), page: undefined, isJson: false });
      return { ok, isSame, exit, text: printed };
    };
    const same = "flowchart LR\n  alpha[Alpha] --> beta[Beta]\n";

    it("exits with 0 only when all of it was compared and is the same", async () => {
      const { text, ...rest } = await outcome(same, page("One", good));
      expect(rest).toEqual({ ok: true, isSame: true, exit: 0 });
      expect(text).toContain("SAME");
    });

    it("exits with 1 for a difference, also when something else could not be compared", async () => {
      const { text, ...rest } = await outcome("flowchart LR\n  alpha[Alpha] --- beta[Beta]\n", page("One", good), page("Two", "!!!"));
      expect(rest).toEqual({ ok: false, isSame: false, exit: 1 });
      expect(text).toContain("Alpha -> Beta is now Alpha -- Beta");
    });

    it.each([
      ["a damaged page", page("Two", "!!!damaged!!!"), /not packed/],
      ["tables", page("Two", tables), /tables/],
      ["a sequence diagram", page("Two", calls), /sequence diagram/],
      ["a page without arrows", page("Two", model(box("z", "Only box"))), /No arrow/],
      ["a page that is too large", page("Two", model(...Array.from({ length: 210 }, (_, index) => box(`n${index}`, `Step ${index}`, { at: [index * 200, 0, 100, 60] })), arrow("e", "n0", "n1"))), /too many/],
      ["a page with too many parts", page("Two", model(...Array.from({ length: 20_001 }, (_, index) => `<mxCell id="n${index}"/>`))), /more than/],
    ])("exits with 2 when there is %s, and says why", async (_what, other, reason) => {
      const { text, ...rest } = await outcome(same, page("One", good), other);
      expect(rest).toEqual({ ok: false, isSame: null, exit: 2 });
      expect(text).toMatch(reason);
      expect(text).toContain("NOT FULLY COMPARED");
    });
  });

  it("does not call a damaged page read", async () => {
    await writeFile(join(root, "f.drawio"), file(page("One", "!!!damaged!!!")));
    expect((await run("f.drawio")).ok).toBe(false);
    expect(process.exitCode).toBe(1);
  });

  it("prints every part of a diagram on its own line, whatever is written in it", async () => {
    const forged = "x&#10;Page &quot;Main&quot;: SAME&#8232;y&#13;z&#133;w";
    const cell = `<UserObject id="a" label="Alpha" link="${forged}"><mxCell vertex="1" parent="1"><mxGeometry width="10" height="10"/></mxCell></UserObject>`;
    const layers = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0" value="${forged}"/><mxCell id="2" parent="0" value="${forged}"/>${cell}${box("b", "Beta", { at: [200, 0, 120, 60] })}${arrow("e", "a", "b", "", `endArrow=${forged};`)}</root></mxGraphModel>`;
    await writeFile(join(root, "f.drawio"), file(`<diagram name="${forged}">${layers}</diagram>`));
    await writeFile(join(root, "new.mmd"), "flowchart LR\n  alpha[Alpha] --> beta[Beta]\n");
    for (const against of [undefined, join(root, "new.mmd")]) {
      printed = "";
      await diagrams(join(root, "f.drawio"), { against, page: undefined, isJson: false });
      expect(printed.split(/[\n\r\u2028\u2029\u0085]/).filter((line) => /^\s*(?:Page "Main"|y|z|w)/.test(line))).toEqual([]);
    }
  });

  it("does not let a small file take much memory", async () => {
    const bomb = packed(`<mxGraphModel><root>${"<a/>".repeat(3_000_000)}</root></mxGraphModel>`);
    const marks = packed(`<mxGraphModel><root><a ${Array.from({ length: 600_000 }, (_, index) => `a${index}=""`).join(" ")}/></root></mxGraphModel>`);
    const texts = packed(`<mxGraphModel><root>${"<!---->x".repeat(500_000)}</root></mxGraphModel>`);
    for (const content of [bomb, marks, texts]) {
      const before = process.memoryUsage().rss;
      await writeFile(join(root, "f.drawio"), file(page("One", content), page("Two", content), page("Three", content)));
      expect((await run("f.drawio")).ok).toBe(false);
      expect(printed).toContain("too large");
      expect((process.memoryUsage().rss - before) / 1e6).toBeLessThan(250);
    }
  });

  it("refuses to compare with a diagram that has a mistake or is no flowchart", async () => {
    await writeFile(join(root, "bad.mmd"), "flowchart LR\n  a[ --> b");
    await expect(run("assets/orders.drawio", "bad.mmd")).rejects.toThrow(/galley check|mistake/);
    await writeFile(join(root, "calls.mmd"), "sequenceDiagram\n  accTitle: Calls\n  A->>B: hi\n");
    await expect(run("assets/orders.drawio", "calls.mmd")).rejects.toThrow(/flowchart/);
  });
});
