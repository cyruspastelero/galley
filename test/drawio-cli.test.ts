import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { diagrams } from "../src/cli/diagrams.js";
import { PageLinks } from "../src/confluence/links.js";
import { box, model, ORDERS, page } from "./drawio-kit.js";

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
  return JSON.parse(printed) as { ok: boolean; diagrams: { name: string; file: string | null; problem: string; pages: { boxes: unknown[]; draft: { code: string }; comparison?: { isSame: boolean; missingBoxes: string[]; line: number } }[] }[] };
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
    // A page that is no flowchart cannot be compared, and is not a difference.
    const both = await run("two.drawio", "orders.mmd");
    expect(both.ok).toBe(true);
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
    expect(same).toMatchObject({ ok: true, diagrams: [{ pages: [{ comparison: { isSame: true, line: 10 } }] }] });
    await writeFile(join(root, "orders.mmd"), code.replace(/.*tellTheCustomer.*\n/g, ""));
    expect(await run("assets/orders.drawio", "orders.mmd")).toMatchObject({ ok: false, diagrams: [{ pages: [{ comparison: { missingBoxes: ["Tell the customer"] } }] }] });
    expect(process.exitCode).toBe(1);
  });

  it("refuses to compare with a diagram that has a mistake or is no flowchart", async () => {
    await writeFile(join(root, "bad.mmd"), "flowchart LR\n  a[ --> b");
    await expect(run("assets/orders.drawio", "bad.mmd")).rejects.toThrow(/galley check|mistake/);
    await writeFile(join(root, "calls.mmd"), "sequenceDiagram\n  accTitle: Calls\n  A->>B: hi\n");
    await expect(run("assets/orders.drawio", "calls.mmd")).rejects.toThrow(/flowchart/);
  });
});
