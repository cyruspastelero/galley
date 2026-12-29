import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configFolder } from "../src/confluence/config-folder.js";
import { PageLinks } from "../src/confluence/links.js";
import { moveByHand } from "../src/confluence/mirror-files.js";
import { DocStore, StoreError } from "../src/server/store.js";

describe("agents that move docs at the same time", () => {
  let root: string;
  const all = [0, 1, 2, 3, 4, 5, 6, 7];
  const text = (path: string): Promise<string> => readFile(join(root, path), "utf8");
  /** Each one opens the folder for itself, as separate commands do. */
  const move = async (from: string, to: string): Promise<unknown> => {
    const store = await DocStore.open(root);
    return moveByHand(store, new PageLinks(store.root), from, to);
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "galley-together-"));
    await Promise.all(all.map((i) => writeFile(join(root, `m${i}.md`), `# M${i}\n\n${all.map((j) => `[to ${j}](m${j}.md)`).join("\n\n")}\n`)));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  });

  it("keeps every link between the docs", async () => {
    await Promise.all(all.map((i) => move(`m${i}.md`, `area-${i}/m${i}.md`)));
    for (const i of all) {
      const markdown = await text(`area-${i}/m${i}.md`);
      for (const j of all) expect(markdown).toContain(i === j ? `[to ${j}](m${j}.md)` : `[to ${j}](../area-${j}/m${j}.md)`);
    }
  });

  it("updates the other links when one doc is deleted meanwhile", async () => {
    const save = DocStore.prototype.save;
    vi.spyOn(DocStore.prototype, "save").mockImplementation(async function (this: DocStore, path, ...rest) {
      if (path === "m1.md") await rm(join(root, path), { force: true });
      return save.call(this, path, ...rest);
    });
    await move("m0.md", "area/m0.md");
    expect(await text("m7.md")).toContain("[to 0](area/m0.md)");
  });

  it("updates the other links when one doc is saved all the time, and names that doc", async () => {
    const save = DocStore.prototype.save;
    vi.spyOn(DocStore.prototype, "save").mockImplementation(async function (this: DocStore, path, ...rest) {
      if (path === "m1.md") throw new StoreError("conflict", "m1.md changed.");
      return save.call(this, path, ...rest);
    });
    await expect(move("m0.md", "area/m0.md")).rejects.toThrow(/moved.*m1\.md/s);
    expect(await text("m7.md")).toContain("[to 0](area/m0.md)");
  });

  it("goes on after a Galley that crashed in the middle of a move", async () => {
    const { pid } = spawnSync(process.execPath, ["-e", ""]);
    await mkdir(configFolder(), { recursive: true });
    await writeFile(join(configFolder(), "moves.lock"), JSON.stringify({ id: "gone", pid }));
    await move("m0.md", "area/m0.md");
    expect(await text("m1.md")).toContain("[to 0](area/m0.md)");
  });
});
