import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installSkills } from "../src/cli/instructions.js";
import { PageLinks } from "../src/confluence/links.js";
import { buildCopy, buildDoc, summarize } from "../src/core/document.js";
import * as timeLimit from "../src/core/time-limit.js";
import { DocStore } from "../src/server/store.js";

let folder: string;
beforeEach(async () => void (folder = await mkdtemp(join(tmpdir(), "galley-audit-"))));
afterEach(() => rm(folder, { recursive: true }));

describe("a doc written to freeze Galley", () => {
  const slow = `<details>\n${"*a **a ".repeat(1500)}b${" a** a*".repeat(1500)}\n</details>`;

  it("is shown as plain text after a few seconds, and at once from then on", () => {
    const doc = buildDoc("slow.md", slow, "");
    expect(doc.markdown).toBe(slow);
    expect(doc.blocks).toHaveLength(1);
    expect(doc.notes[0]).toMatchObject({ level: "warning", message: expect.stringContaining("too long") as string });
    const started = process.cpuUsage(); // Not the clock: a busy computer must not fail this.
    expect(summarize("slow.md", slow, "").title).toBe("slow");
    expect(buildCopy("slow.md", slow, "confluence").html).toContain("*a **a");
    expect(process.cpuUsage(started).user / 1000).toBeLessThan(1000);
  });

  it("retries formatting ten minutes after a timeout even when the doc stayed open", () => {
    const markdown = "# Release checklist\n\nReady for review.";
    const read = () => buildDoc("draft.md", markdown, "").title;
    const clock = vi.spyOn(Date, "now");
    const format = vi.spyOn(timeLimit, "withinLimit").mockReturnValueOnce(null);
    try {
      const start = Date.now();
      clock.mockReturnValue(start);
      expect(read()).toBe("draft");
      clock.mockReturnValue(start + 9 * 60_000);
      expect(read()).toBe("draft");
      clock.mockReturnValue(start + 10 * 60_000);
      expect(read()).toBe("Release checklist");
    } finally {
      format.mockRestore();
      clock.mockRestore();
    }
  });

  it("costs no more when the settings at the top are what is slow", () => {
    const settings = Array.from({ length: 40_000 }, (_, index) => `k${index}: 1`).join("\n");
    const markdown = `---\n${settings}\n---\n# Text`;
    buildDoc("settings.md", markdown, "");
    const started = process.cpuUsage();
    expect(buildDoc("settings.md", markdown, "").markdown).toBe(markdown);
    expect(buildCopy("settings.md", markdown, "markdown").text).toBe("# Text");
    expect(process.cpuUsage(started).user / 1000).toBeLessThan(1000);
  });

  it("does not slow down on a diagram of blank lines or a title full of brackets", () => {
    const started = process.cpuUsage(); // Not the clock: a busy computer must not fail this.
    buildDoc("a.md", `\`\`\`mermaid\n${" \n".repeat(20_000)}x\n\`\`\``, "");
    buildDoc("b.md", `<details><summary>${"<".repeat(40_000)}</summary>x</details>`, "");
    expect(process.cpuUsage(started).user / 1000).toBeLessThan(2500);
  });
});

describe("links in a shared folder", () => {
  it("cannot show or upload a hidden file, or a file of another kind", async () => {
    await writeFile(join(folder, ".env"), "SECRET=1");
    await writeFile(join(folder, "config.json"), "{}");
    await mkdir(join(folder, ".private"));
    await writeFile(join(folder, ".private/real.png"), "x");
    await symlink(".env", join(folder, "chart.png"));
    await symlink(".env", join(folder, "notes.md"));
    await symlink("config.json", join(folder, "data.png"));
    await symlink(".private", join(folder, "pictures"));
    const store = await DocStore.open(folder);
    expect(await store.list()).toEqual([]);
    for (const path of ["chart.png", "data.png", "pictures/real.png"]) await expect(store.readFile(path), path).rejects.toMatchObject({ code: "invalid" });
    await expect(store.read("notes.md")).rejects.toMatchObject({ code: "invalid" });
  });

  it("still lead to ordinary docs in the folder", async () => {
    await writeFile(join(folder, "real.md"), "# Real");
    await symlink("real.md", join(folder, "alias.md"));
    expect((await (await DocStore.open(folder)).read("alias.md")).title).toBe("Real");
  });

  it("cannot make init write skills somewhere else", async () => {
    const elsewhere = join(folder, "elsewhere");
    const docs = join(folder, "docs");
    await mkdir(elsewhere);
    await mkdir(docs);
    await symlink(elsewhere, join(docs, ".claude"));
    expect((await installSkills(docs, { followLinks: false })).join()).toContain("leads outside");
    expect(await readdir(elsewhere)).toEqual([]);
    await installSkills(docs, { followLinks: true });
    expect(await readdir(elsewhere)).toEqual(["skills"]);
  });
});

it("knows a page belongs to a doc, whichever folder Galley was opened on", async () => {
  await mkdir(join(folder, "a"));
  await writeFile(join(folder, "a/one.md"), "# One");
  const link = { pageId: "1", spaceId: "7", site: "acme.atlassian.net", url: "", version: 1, hash: "" };
  await new PageLinks(folder).set("a/one.md", link);
  const inner = new PageLinks(join(folder, "b"));
  expect(await inner.ownerOf("acme.atlassian.net", "1", "two.md")).toBe(join(folder, "a/one.md"));
  expect(await new PageLinks(folder).ownerOf("acme.atlassian.net", "1", "a/one.md")).toBeNull();
  await rm(join(folder, "a/one.md"));
  expect(await inner.ownerOf("acme.atlassian.net", "1", "two.md")).toBeNull();
});
