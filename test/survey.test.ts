import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { surveyCommand } from "../src/cli/survey.js";
import { survey } from "../src/confluence/survey.js";
import type { AdfNode } from "../src/confluence/adf.js";
import { PageLinks } from "../src/confluence/links.js";
import { type Kit, openKit, SITE } from "./mirror-kit.js";

const NOW = new Date("2026-12-29T00:00:00Z");
const long = (count: number): string => Array.from({ length: count }, (_, index) => `word${index}`).join(" ");
let kit: Kit;

beforeEach(async () => void (kit = await openKit()));
afterEach(async () => {
  await kit.close();
  process.exitCode = undefined;
});

const put = async (files: Record<string, string>, folder = kit.root): Promise<void> => {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await writeFile(join(folder, path), text);
  }
};
/** Only what says how large the picture is. */
const png = (width: number, height: number): Buffer => {
  const bytes = Buffer.alloc(33);
  Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(bytes);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
};
const look = (folder = kit.root) => survey(folder, NOW);

describe("surveying a folder of docs", () => {
  it("lists what is left of the page only, with draw.io by itself and first", async () => {
    await put({ "a.md": `# A\n\n${long(60)}\n\n{kept:jira macro}\n`, "b.md": `# B\n\n${long(60)}\n\n{kept:drawio macro}\n\n{kept:drawio macro 2}\n\n\`{kept:shown as code}\`\n` });
    const { pages } = await look();
    expect(pages.map(({ path, drawio, kept, needs }) => [path, drawio, kept, needs])).toEqual([
      ["b.md", 2, [], ["draw.io"]],
      ["a.md", 0, ["jira macro"], ["kept-parts"]],
    ]);
  });

  it("gives the diagrams of each other tool a need of their own, and leaves unknown parts with the others", async () => {
    const parts = (...names: string[]): string => names.map((name) => `{kept:${name}}\n`).join("\n");
    await put({
      "a.md": `# A\n\n${parts("Gliffy Diagram macro", "gliffy macro 2", "jira macro", "drawio macro")}`,
      "b.md": `# B\n\n${parts("lucidchart macro", "Lucid Embed macro", "PlantUML Render macro", "Mermaid Charts Viewer macro", "excalidraw macro", "Miro macro")}`,
      "c.md": `# C\n\n${parts("vision macro", "miroslav macro", "Gliffy export.pdf")}`,
    });
    const { pages, counts, diagrams } = await look();
    expect(Object.fromEntries(pages.map(({ path, oldDiagrams, kept, needs }) => [path, { oldDiagrams, kept, needs }]))).toEqual({
      "a.md": { oldDiagrams: { "draw.io": 1, gliffy: 2 }, kept: ["jira macro"], needs: ["draw.io", "gliffy", "kept-parts"] },
      "b.md": { oldDiagrams: { lucidchart: 2, plantuml: 1, mermaid: 1, excalidraw: 1, miro: 1 }, kept: [], needs: ["lucidchart", "plantuml", "mermaid", "excalidraw", "miro"] },
      "c.md": { oldDiagrams: {}, kept: ["vision macro", "miroslav macro", "Gliffy export.pdf"], needs: ["kept-parts"] },
    });
    expect(counts).toMatchObject({ "draw.io": 1, gliffy: 1, lucidchart: 1, "kept-parts": 2 });
    expect(diagrams).toEqual({ left: 9, byTool: { "draw.io": 1, gliffy: 2, lucidchart: 2, plantuml: 1, mermaid: 1, excalidraw: 1, miro: 1 }, pictures: 0, unread: 0 });
  });

  it("counts down to zero once the old diagrams are drawn in Galley", async () => {
    await put({ "a.md": "# A\n\n```mermaid\nflowchart TD\n  a --> b\n```\n" });
    expect((await look()).diagrams).toEqual({ left: 0, byTool: {}, pictures: 0, unread: 0 });
  });

  it("lists the pictures of each page to look at, without icons and the saved pictures of draw.io diagrams", async () => {
    await put({ "a.md": "# A\n\n![The old flow](assets/flow.png) and again ![](assets/flow.png)\n\n![Tick](assets/tick.png) ![Bell](assets/icons/bell.svg)\n\n![Saved](assets/saved.png)\n\n![Shared][x] ![Gone](assets/gone.png) ![Web](https://example.com/map.png)\n\n[x]: b/shared.svg\n", "b/shared.svg": "<svg/>", "assets/icons/bell.svg": "<svg/>" });
    await writeFile(join(kit.root, "assets/flow.png"), png(900, 40));
    await writeFile(join(kit.root, "assets/tick.png"), png(32, 32));
    await writeFile(join(kit.root, "assets/saved.png"), png(900, 400));
    const diagram = { name: "Flow", file: null, preview: join(kit.root, "assets/saved.png"), problem: "" };
    await new PageLinks(kit.root).set("a.md", { pageId: "1", spaceId: "7", site: SITE, url: "", version: 1, hash: "", diagrams: [diagram] });
    const { pages, diagrams } = await look();
    expect(pages[0]?.pictures).toEqual([
      { path: "assets/flow.png", alt: "The old flow" },
      { path: "b/shared.svg", alt: "Shared" },
      { path: "assets/gone.png", alt: "Gone" },
      { path: "https://example.com/map.png", alt: "Web" },
    ]);
    expect(diagrams.pictures).toBe(4);
    expect(pages[0]?.needs).not.toContain("kept-parts");
  });

  it("tells an empty page, a stub, and one that only lists its children apart", async () => {
    await put({ "empty.md": "# Empty\n", "stub.md": "# Stub\n\nTo be written.\n", "parent.md": "# Parent\n\n{children}\n", "parent/one.md": `# One\n\n${long(80)}\n`, "parent/two.md": "# Two\n\n| a |\n|---|\n| b |\n" });
    const { pages } = await look();
    expect(Object.fromEntries(pages.map(({ path, content }) => [path, content]))).toEqual({ "empty.md": "empty", "stub.md": "stub", "parent.md": "child-list", "parent/one.md": "text", "parent/two.md": "text" });
  });

  it("finds titles that are the same or nearly, and pages with the same text", async () => {
    await put({ "a.md": `# Refund policy\n\n${long(60)}\n`, "b/c.md": `# Copy of Refund Policies (old)\n\n${long(60)}\n`, "d.md": "# Sprint 12\n", "e.md": "# Sprint 13\n" });
    const found = await look();
    expect(found.similarTitles).toEqual([["a.md", "b/c.md"]]);
    expect(found.sameText).toEqual([["a.md", "b/c.md"]]);
  });

  it("finds folders with one page, deep pages, long pages and pages alone at the top", async () => {
    await put({ "a.md": "# A\n", "a/b.md": "# B\n", "a/b/c/d/e/f.md": "# F\n", "long.md": `# Long\n\n${long(3500)}\n` });
    const { singles, pages } = await look();
    expect(singles).toContainEqual({ folder: "a", isPage: true, only: "a/b.md" });
    expect(singles).toContainEqual({ folder: "a/b/c/d/e", isPage: false, only: "a/b/c/d/e/f.md" });
    const needs = (path: string) => pages.find((page) => page.path === path)?.needs;
    expect(needs("a/b/c/d/e/f.md")).toContain("deep");
    expect(needs("long.md")).toEqual(["alone-at-top", "long"]);
    expect(needs("a.md")).not.toContain("alone-at-top");
  });

  it("finds links that lead nowhere, and the dates and addresses on a page", async () => {
    await put({ "a.md": "# A\n\n[gone](b/gone.md) [there](c.md#x) ![pic](assets/no.png) [web](https://example.com)\n\nDecided 2021-03-04, checked 5 June 2022. Ask mara@example.com.\n", "c.md": "# C\n" });
    const page = (await look()).pages.find(({ path }) => path === "a.md");
    expect(page).toMatchObject({ brokenLinks: ["b/gone.md", "assets/no.png"], newestDate: "2022-06-05", people: ["mara@example.com"] });
    expect(page?.needs).toEqual(expect.arrayContaining(["broken-links", "old", "names"]));
  });

  it("takes no more work per page in a large space than in a small one", async () => {
    const work = async (from: number, to: number): Promise<number> => {
      await put(Object.fromEntries(Array.from({ length: to - from }, (_, index) => [`f${(from + index) % 20}/p${from + index}.md`, `# Page ${from + index}\n\n${long(400)}\n\n[next](p${from + index + 20}.md)\n`])));
      const start = process.cpuUsage();
      expect((await look()).pages).toHaveLength(to);
      const { user, system } = process.cpuUsage(start);
      return user + system;
    };
    // Compared with itself, because the time on the clock depends on what else the computer is doing.
    const small = await work(0, 150);
    const large = await work(150, 600);
    // Four times the pages: about 4 when each page costs the same, about 16 when each is compared with all others.
    expect(large / small).toBeLessThan(8);
  }, 60_000);
});

describe("surveying a synced space", () => {
  const mention = (id: string, text: string): AdfNode => ({ type: "mention", attrs: { id, text } });

  it("looks at the copy of the space, from its home page down", async () => {
    kit.addPage("204", "Old notes", "", "200", [{ type: "paragraph", content: [mention("mara-2", "@Mara Cruz"), mention("me-1", "@Sam Reyes")] }]);
    kit.fake.pages.get("204")!.changedAt = "2023-02-03T10:00:00.000Z";
    kit.fake.folders.set("300", { title: "Nothing here", parentId: "200" });
    await kit.start();
    await put({ "local.md": "# Local\n" });
    const found = await look();
    expect(found.folder).toBe(join(kit.root, "confluence"));
    expect(found.pages.map(({ path }) => path)).not.toContain("local.md");
    const byPath = new Map(found.pages.map((page) => [page.path, page]));
    expect(byPath.get("overview.md")).toMatchObject({ depth: 0, isHome: true });
    expect(byPath.get("overview.md")?.needs).not.toContain("alone-at-top");
    expect(byPath.get("overview/old-notes.md")).toMatchObject({ depth: 1, changedAt: "2023-02-03", people: ["Mara Cruz"], pageId: "204" });
    expect(byPath.get("overview/old-notes.md")?.needs).toEqual(expect.arrayContaining(["old", "alone-at-top", "names"]));
    expect(byPath.get("overview/plans.md")?.needs).not.toContain("alone-at-top");
    expect(found.emptyFolders).toEqual(["Nothing here"]);
    expect(kit.writes()).toBe(0);
  });
});

it("prints the survey as text and as JSON", async () => {
  await put({ "a.md": "# A\n\n{kept:drawio macro}\n\n{kept:gliffy macro}\n", "b.md": "# B\n\n![The old flow](assets/flow.png)\n" });
  let printed = "";
  vi.spyOn(process.stdout, "write").mockImplementation((text) => ((printed += String(text)), true));
  await surveyCommand(kit.root, false);
  expect(printed).toMatch(/2 pages/);
  expect(printed).toMatch(/a\.md.*draw\.io/);
  expect(printed.split("\n")[1]).toBe("Old diagrams left: 2 (draw.io 1, gliffy 1). Pictures to look at: 1");
  expect(printed).toContain("Pictures to look at: some may be diagrams\n  b.md  assets/flow.png  The old flow");
  printed = "";
  await surveyCommand(kit.root, true);
  expect(JSON.parse(printed)).toMatchObject({ diagrams: { left: 2, byTool: { "draw.io": 1, gliffy: 1 }, pictures: 1 }, pages: [{ path: "a.md" }, { path: "b.md" }] });
});
