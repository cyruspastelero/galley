import { describe, expect, it } from "vitest";
import { buildCopy } from "../src/core/document.js";
import { imageSize } from "../src/core/image-size.js";
import { columnWidths, PAGE_WIDTH, WIDE_WIDTH } from "../src/core/table-width.js";
import { htmlToAdf, placeAssets } from "../src/confluence/adf.js";

const sum = (widths: number[]): number => widths.reduce((total, width) => total + width, 0);
const bytes = (hex: string): Uint8Array => new Uint8Array(Buffer.from(hex.replaceAll(" ", ""), "hex"));
const png = (width: number, height: number): Uint8Array =>
  bytes(`89504e470d0a1a0a 0000000d 49484452 ${width.toString(16).padStart(8, "0")} ${height.toString(16).padStart(8, "0")}`);

describe("table widths", () => {
  it("fills the text width and gives the long column the room", () => {
    const widths = columnWidths([["Id", "What happens"], ["1", "The export is split into messages of 500 records, and each is retried three times."]]);
    expect(sum(widths)).toBe(PAGE_WIDTH);
    expect(widths[1]).toBeGreaterThan(widths[0]! * 3);
  });

  it("goes wide only when the columns need it", () => {
    expect(sum(columnWidths([["A", "B", "C"], ["one", "two", "three"]]))).toBe(PAGE_WIDTH);
    const long = "Several words that take up quite a lot of room in a cell";
    expect(sum(columnWidths([Array(6).fill("Heading"), Array(6).fill(long)]))).toBe(WIDE_WIDTH);
  });

  it("never squeezes a column below its longest word, up to Confluence's limit", () => {
    const widths = columnWidths([["Setting", "Use"], ["GALLEY_CONFLUENCE_TOKEN", "x ".repeat(400)]]);
    expect(widths[0]).toBeGreaterThan(180);
    expect(sum(columnWidths([Array(30).fill("Heading")]))).toBeLessThanOrEqual(1800);
    expect(Math.min(...columnWidths([Array(30).fill("averyveryverylongword")]))).toBeGreaterThanOrEqual(48);
  });

  const widthsOf = (markdown: string): number[] =>
    [...buildCopy("a.md", markdown, "confluence").html.matchAll(/<th data-colwidth="(\d+)"/g)].map((match) => Number(match[1]));

  it("keeps short words, statuses, dates and code in one piece", () => {
    // Measured in Atlassian's editor: "Service" needs 76 pixels, and a status or date never wraps nicely.
    const long = "Split the job into messages and test a full nightly run before the end of the month";
    const [service, state, due, setting] = widthsOf(
      `| Service | State | Due | Setting | Left to do | Risk |\n|---|---|---|---|---|---|\n| Export | {status:green:On track} | {date:2027-01-31} | \`RETRIES\` | ${long} | ${long} |`,
    );
    expect(service).toBeGreaterThanOrEqual(80);
    expect(widthsOf(`| Owner | Left to do |\n|---|---|\n| Maria | ${long} |`)[0]).toBeGreaterThanOrEqual(72); // Bold, it broke at 65.
    expect(state).toBeGreaterThanOrEqual(95);
    expect(due).toBeGreaterThanOrEqual(120);
    expect(setting).toBeGreaterThanOrEqual(90);
  });

  it("gives a column of pictures room to show them", () => {
    const [, screen] = widthsOf(`| Step | Screen |\n|---|---|\n| ${"Open the settings and look for it. ".repeat(6)} | ![](a.png) |`);
    expect(screen).toBeGreaterThan(300);
  });

  it("counts Chinese, Japanese and Korean letters as the wide letters they are", () => {
    const [name] = columnWidths([["名前", "Notes"], ["ステータス", "A long English sentence that wants all of the room it can get here."]]);
    expect(name).toBeGreaterThan(100);
  });

  it("handles a huge table, and sets no widths when there are more columns than fit", () => {
    expect(sum(columnWidths(Array.from({ length: 2000 }, () => ["word ".repeat(100), "b"])))).toBe(PAGE_WIDTH);
    expect(columnWidths([Array(40).fill("x")])).toEqual([]);
  });

  it("sizes a table that follows a task like any other table", () => {
    const { html } = buildCopy("a.md", "- [ ] Check this\n\n  | A | B |\n  |---|---|\n  | 1 | 2 |\n", "confluence");
    expect(html).toContain('data-table-width="760"');
  });

  it("reaches Confluence, and leaves tables inside other blocks to fit their block", () => {
    const table = "| Id | What |\n|---|---|\n| 1 | A longer cell |";
    const [node] = htmlToAdf(buildCopy("a.md", table, "confluence").html).content;
    expect(node?.attrs).toMatchObject({ layout: "center", width: 760 });
    const widths = node?.content?.[1]?.content?.map((cell) => (cell.attrs?.["colwidth"] as number[])[0]!) ?? [];
    expect(sum(widths)).toBe(760);
    const nested = htmlToAdf(buildCopy("a.md", `<details><summary>More</summary>\n\n${table}\n\n</details>`, "confluence").html);
    expect(JSON.stringify(nested)).toContain('"table"');
    expect(JSON.stringify(nested)).not.toContain("colwidth");
  });

  it("says so when a table has too many columns to read", () => {
    const row = `|${" x |".repeat(9)}`;
    const { notes } = buildCopy("a.md", `${row}\n|${"---|".repeat(9)}\n${row}`, "confluence");
    expect(notes).toEqual([expect.objectContaining({ level: "info", message: expect.stringContaining("9 columns") as string })]);
  });
});

describe("picture sizes", () => {
  it("reads the size of every kind of picture Galley uploads", () => {
    expect(imageSize(png(640, 480))).toEqual({ width: 640, height: 480 });
    expect(imageSize(bytes("474946383961 8002 e001 000000"))).toEqual({ width: 640, height: 480 });
    expect(imageSize(bytes("ffd8 ffe0 0004 0000 ffc0 0011 08 01e0 0280 03 000000000000000000"))).toEqual({ width: 640, height: 480 });
    expect(imageSize(bytes("52494646 00000000 57454250 56503858 0a000000 00000000 7f0200 df0100"))).toEqual({ width: 640, height: 480 });
  });

  it("turns the size of a phone photo the way the photo is shown", () => {
    const exif = "ffe1 0022 457869660000 4d4d002a00000008 0001 0112 0003 00000001 0006 0000 00000000";
    expect(imageSize(bytes(`ffd8 ${exif} ffc0 0011 08 01e0 0280 03 000000000000000000`))).toEqual({ width: 480, height: 640 });
  });

  it("skips the padding some cameras write", () => {
    expect(imageSize(bytes("ffd8 ffffff c0 0011 08 01e0 0280 03 000000000000000000"))).toEqual({ width: 640, height: 480 });
  });

  it("gives up on a damaged file instead of guessing", () => {
    for (const hex of ["", "89504e470d0a1a0a", "ffd8", "ffd8ffe00000", "ffd8ffe0ffff00", "474946383961"]) expect(imageSize(bytes(hex)), hex).toBeNull();
  });

  const place = (size: { width: number; height: number }, isDiagram: boolean) => {
    const adf = htmlToAdf('<p><a href="https://galley.invalid/asset/1">[Diagram 1]</a></p>');
    return placeAssets(adf, new Map([[1, { fileId: "f", collection: "c", alt: "", size, isDiagram }]])).content[0];
  };
  it("shows a small diagram at its own size", () => {
    expect(place({ width: 300, height: 200 }, true)).toMatchObject({
      attrs: { layout: "center", width: 300, widthType: "pixel" },
      content: [{ attrs: { width: 300, height: 200 } }],
    });
  });

  it("keeps a big photo inside the text and lets a big diagram go wide", () => {
    expect(place({ width: 3000, height: 2000 }, false)?.attrs).toMatchObject({ layout: "center", width: 760 });
    expect(place({ width: 1400, height: 300 }, true)?.attrs).toMatchObject({ layout: "wide", width: 960 });
  });
});
