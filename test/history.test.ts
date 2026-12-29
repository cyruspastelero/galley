import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashText } from "../src/core/parse.js";
import { History } from "../src/server/history.js";
import { drop, LIMITS, thin } from "../src/server/history-limits.js";
import { DocStore } from "../src/server/store.js";

let around: string;
let root: string;
let store: DocStore;
beforeEach(async () => {
  around = await realpath(await mkdtemp(join(tmpdir(), "galley-history-")));
  root = join(around, "docs");
  await mkdir(root);
  store = await DocStore.open(root);
});
afterEach(async () => {
  vi.useRealTimers();
  await store.settled();
  await rm(around, { recursive: true, force: true });
});

const put = (path: string, text: string): Promise<void> => writeFile(join(root, path), text);
/** Oldest first, as "who: text". */
async function told(path: string, from = store): Promise<string[]> {
  const versions = [...(await from.versions(path))].reverse();
  return Promise.all(versions.map(async ({ id, by }) => `${by}: ${(await from.version(path, id)).markdown}`));
}
const files = async (): Promise<string[]> => (await readdir(join(root, ".galley/history"), { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
const texts = async (): Promise<string[]> => (await files()).filter((file) => file.includes("/texts/"));

describe("what is kept", () => {
  it("keeps the text before and after a save", async () => {
    await put("a.md", "one");
    await store.save("a.md", "two", hashText("one"), "edited");
    expect(await told("a.md")).toEqual(["found: one", "edited: two"]);
  });

  it("reports a conflict when another writer changes the file while Galley records the save", async () => {
    await put("a.md", "one");
    const note = store.history.note.bind(store.history);
    const change = vi.spyOn(store.history, "note").mockImplementationOnce(async (...args) => {
      await put("a.md", "an agent wrote this");
      return note(...args);
    });
    try {
      await expect(store.save("a.md", "my typing", hashText("one"), "edited")).rejects.toMatchObject({
        code: "conflict", current: { markdown: "an agent wrote this" },
      });
      expect(await readFile(join(root, "a.md"), "utf8")).toBe("an agent wrote this");
      expect(await told("a.md")).toContain("edited: my typing");
    } finally {
      change.mockRestore();
    }
  });

  it("keeps what an agent wrote over another agent's text", async () => {
    for (const text of ["first agent", "second agent", "first agent again"]) {
      await put("a.md", text);
      await store.noteDisk("a.md");
    }
    expect(await told("a.md")).toEqual(["found: first agent", "disk: second agent", "disk: first agent again"]);
  });

  it("keeps the same text once, and tells the same news once", async () => {
    for (const path of ["a.md", "b.md"]) await put(path, "same");
    for (const path of ["a.md", "b.md", "a.md"]) await store.noteDisk(path);
    expect(await texts()).toHaveLength(1);
    expect(await told("a.md")).toEqual(["found: same"]);
  });

  it("keeps versions and restores separate for different files with lookalike names", async () => {
    const first = "plan.md";
    const second = "ｐｌａｎ.md";
    await put(first, "one");
    await put(second, "two");
    await store.noteDisk(first);
    await store.noteDisk(second);
    const [other] = await store.versions(second);
    expect(await told(first)).toEqual(["found: one"]);
    expect(await told(second)).toEqual(["found: two"]);
    await expect(store.version(first, other!.id)).rejects.toMatchObject({ code: "missing" });
    await expect(store.restore(first, other!.id, hashText("one"))).rejects.toMatchObject({ code: "missing" });
    expect(await readFile(join(root, first), "utf8")).toBe("one");
  });

  it("shares history across letter case only on disks that share the file", async () => {
    await put("Plan.md", "one");
    await store.noteDisk("Plan.md");
    const alias = await store.isSame("plan.md", "Plan.md");
    await put("plan.md", "two");
    await store.noteDisk("plan.md");
    expect(await told("Plan.md")).toEqual(alias ? ["found: one", "disk: two"] : ["found: one"]);
    expect(await told("plan.md")).toEqual(alias ? ["found: one", "disk: two"] : ["found: two"]);
  });

  it("follows a rename to a lookalike path without following the old name when reused", async () => {
    await put("plan.md", "one");
    await store.rename("plan.md", "ｐｌａｎ.md");
    await put("plan.md", "two");
    await store.noteDisk("plan.md");
    expect(await told("ｐｌａｎ.md")).toEqual(["found: one", "moved: one"]);
    expect(await told("plan.md")).toEqual(["found: one", "left: one", "disk: two"]);
  });

  it("says who wrote it when another process saw the change on disk first", async () => {
    await put("a.md", "one");
    const history = new History(root);
    await history.seen(join(root, "a.md"), "one");
    await history.seen(join(root, "a.md"), "two");
    await history.note(join(root, "a.md"), "two", "synced");
    expect(await told("a.md")).toEqual(["found: one", "synced: two"]);
  });

  it("follows a doc that moves, and starts nothing wrong at its old place", async () => {
    await put("a.md", "one");
    await store.save("a.md", "two", hashText("one"), "edited");
    await store.rename("a.md", "b.md");
    await store.create("a.md", "another doc", "edited");
    expect(await told("b.md")).toEqual(["found: one", "edited: two", "moved: two"]);
    expect((await store.versions("b.md"))[0]?.what).toBe("Moved here from a.md");
    await store.rename("b.md", "c.md");
    expect((await told("c.md")).slice(0, 2)).toEqual(["found: one", "edited: two"]);
    expect((await told("a.md")).at(-1)).toBe("edited: another doc");
  });

  it("stays when a doc goes to the trash or is deleted on disk", async () => {
    await put("a.md", "one");
    await store.trash("a.md");
    expect(await told("a.md")).toEqual(["found: one", "trashed: one"]);
    await put("b.md", "text");
    await store.noteDisk("b.md");
    await rm(join(root, "b.md"));
    await store.noteDisk("b.md");
    expect(await told("b.md")).toEqual(["found: text", "deleted: text"]);
  });

  it("is never listed, searched or offered to git", async () => {
    await put("a.md", "needle");
    await store.noteDisk("a.md");
    expect((await store.list()).map(({ path }) => path)).toEqual(["a.md"]);
    expect(await store.search("needle")).toHaveLength(1);
    expect(await readFile(join(root, ".galley/history/.gitignore"), "utf8")).toBe("*\n");
  });

  it("can be read by nobody else on this computer", async () => {
    await put("a.md", "private");
    await store.noteDisk("a.md");
    for (const file of await files()) expect((await stat(file)).mode & 0o077).toBe(0);
  });

  it("is the same one from a folder inside, and in a folder that is a copy of a space", async () => {
    await mkdir(join(root, "confluence"));
    await put("confluence/a.md", "one");
    await store.noteDisk("confluence/a.md");
    const inside = await DocStore.open(join(root, "confluence"));
    await inside.save("a.md", "two", hashText("one"), "edited");
    await (await store.within("confluence")).save("a.md", "three", hashText("two"), "synced");
    expect(await told("confluence/a.md")).toEqual(["found: one", "edited: two", "synced: three"]);
    expect(await told("a.md", inside)).toHaveLength(3);
  });
});

describe("restoring", () => {
  it("keeps the current text first", async () => {
    await put("a.md", "one");
    await store.save("a.md", "two", hashText("one"), "edited");
    await put("a.md", "an agent, just now");
    const first = (await store.versions("a.md")).at(-1)!;
    const { doc } = await store.restore("a.md", first.id, hashText("an agent, just now"));
    expect(doc.markdown).toBe("one");
    expect(await told("a.md")).toEqual(["found: one", "edited: two", "disk: an agent, just now", "restored: one"]);
  });

  it("does nothing when the doc changed after the reader looked", async () => {
    await put("a.md", "one");
    await store.save("a.md", "two", hashText("one"), "edited");
    const [, first] = await store.versions("a.md");
    await put("a.md", "three");
    await expect(store.restore("a.md", first!.id, hashText("two"))).rejects.toMatchObject({ code: "conflict", current: { markdown: "three" } });
    expect(await readFile(join(root, "a.md"), "utf8")).toBe("three");
  });

  it("brings back a doc that is gone", async () => {
    await put("a.md", "one");
    await store.trash("a.md");
    const [newest] = await store.versions("a.md");
    expect((await store.restore("a.md", newest!.id, null)).doc.markdown).toBe("one");
  });

  it("puts the current text in the trash when the history cannot be written", async () => {
    await put("a.md", "one");
    await store.save("a.md", "two", hashText("one"), "edited");
    const [, first] = await store.versions("a.md");
    await put("a.md", "only here");
    vi.spyOn(History.prototype, "seen").mockResolvedValue(null);
    await store.restore("a.md", first!.id, hashText("only here"));
    vi.restoreAllMocks();
    const trashed = (await readdir(join(root, ".galley/trash"), { recursive: true })).filter((path) => path.endsWith(".md"));
    expect(await readFile(join(root, ".galley/trash", trashed[0]!), "utf8")).toBe("only here");
  });

  it("refuses a version whose text was changed", async () => {
    await put("a.md", "one");
    await store.noteDisk("a.md");
    await writeFile((await texts())[0]!, "two");
    const [version] = await store.versions("a.md");
    await expect(store.version("a.md", version!.id)).rejects.toMatchObject({ code: "missing" });
  });
});

describe("when it cannot be written", () => {
  it("still saves, and says so once", async () => {
    await put("a.md", "one");
    await writeFile(join(root, ".galley"), "in the way");
    const problems: string[] = [];
    store.history.onProblem = (message) => problems.push(message);
    await store.save("a.md", "two", hashText("one"), "edited");
    await store.save("a.md", "three", hashText("two"), "edited");
    expect(await readFile(join(root, "a.md"), "utf8")).toBe("three");
    expect(problems).toHaveLength(1);
  });

  it("still saves in a full or locked history", async () => {
    await put("a.md", "one");
    await store.noteDisk("a.md");
    const folder = join(root, ".galley/history/texts");
    await chmod(folder, 0o500);
    await store.save("a.md", "two", hashText("one"), "edited");
    await chmod(folder, 0o700);
    expect(await readFile(join(root, "a.md"), "utf8")).toBe("two");
  });

  it("never writes through a link that leads out of the folder", async () => {
    await mkdir(join(around, "elsewhere"));
    await put("a.md", "one");
    for (const link of [".galley", ".galley/history"]) {
      await rm(join(root, ".galley"), { recursive: true, force: true });
      if (link !== ".galley") await mkdir(join(root, ".galley"));
      await symlink(join(around, "elsewhere"), join(root, link));
      await store.noteDisk("a.md");
      expect(await readdir(join(around, "elsewhere"))).toEqual([]);
    }
  });

  it("ignores entries that Galley did not write", async () => {
    await put("a.md", "one");
    await store.noteDisk("a.md");
    const entry = (await files()).find((file) => file.endsWith(".json"))!;
    await writeFile(entry.replace(/[^/]+$/, "zzzzzzzzzzzzz.json"), "{");
    await writeFile(entry.replace(/[^/]+$/, "zzzzzzzzzzzzy.json"), JSON.stringify({ path: "a.md", by: "Claude", hash: "../../secret", size: 1 }));
    expect(await told("a.md")).toEqual(["found: one"]);
  });
});

describe("limits", () => {
  const MINUTE = 60_000;
  const entry = (time: number, by: string, size = 100) => ({ id: String(time), time, by, size, hash: String(time) }) as Parameters<typeof thin>[0][number];
  const left = (entries: ReturnType<typeof entry>[], now = 100 * MINUTE): number[] => {
    const gone = new Set(thin(entries, now));
    return entries.filter((one) => !gone.has(one)).map(({ time }) => time);
  };

  it("thins what one reader typed within a minute", () => {
    expect(left([entry(0, "found"), ...[1, 2, 3, 4].map((second) => entry(second * 1000, "edited"))])).toEqual([0, 4000]);
  });
  it("keeps a text that somebody else replaced", () => {
    expect(left([entry(0, "found"), entry(1000, "edited"), entry(2000, "disk"), entry(3000, "edited"), entry(4000, "edited")])).toEqual([0, 1000, 2000, 4000]);
  });
  it("never thins what changed on disk, because two agents look the same there", () => {
    expect(left([0, 1000, 2000, 3000].map((time) => entry(time, "disk")))).toHaveLength(4);
  });
  it("keeps the last text before a large deletion, also a slow one", () => {
    expect(left([entry(0, "found", 10), ...[50, 400, 350, 280, 150, 60].map((size, index) => entry((index + 1) * 1000, "edited", size))])).toEqual([0, 2000, 5000, 6000]);
  });
  it("keeps that text also while the reader goes on typing", () => {
    const all = [10, 50, 400, 350, 280, 150, 60, 20, 10].map((size, index) => entry(index * 1000, index ? "edited" : "found", size));
    let kept: typeof all = [];
    for (const one of all) {
      kept.push(one);
      const gone = new Set(thin(kept, 100 * MINUTE));
      kept = kept.filter((version) => !gone.has(version));
    }
    expect(kept.map(({ size }) => size)).toContain(400);
  });
  it("leaves alone what was written just now", () => {
    expect(left([entry(0, "found"), entry(1000, "edited"), entry(2000, "edited")], 3000)).toHaveLength(3);
  });

  it("drops the oldest by age and size, but always keeps the newest of each doc", () => {
    const now = LIMITS.age * 3;
    const old = Array.from({ length: LIMITS.newest + 5 }, (_, index) => entry(index, "disk"));
    expect(drop([old], now).map(({ time }) => time)).toEqual([0, 1, 2, 3, 4]);
    const large = Array.from({ length: LIMITS.newest + 5 }, (_, index) => entry(now - LIMITS.recent - 1000 + index, "disk", Math.floor(LIMITS.size / (LIMITS.newest + 2))));
    expect(drop([large], now)).toHaveLength(3);
  });

  it("keeps the newest versions of both lookalike files when tidying", async () => {
    await put("plan.md", "first");
    await store.noteDisk("plan.md");
    for (let i = 0; i < LIMITS.newest; i++) {
      await put("ｐｌａｎ.md", String(i));
      await store.noteDisk("ｐｌａｎ.md");
    }
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + LIMITS.age + MINUTE);
    await store.history.tidy(root);
    expect(await told("plan.md")).toEqual(["found: first"]);
  });

  it("deletes a text once no version needs it, but not one that was just written", async () => {
    await put("a.md", "one");
    await store.noteDisk("a.md");
    const orphan = join(root, ".galley/history/texts", `${"a".repeat(64)}.md`);
    const fresh = join(root, ".galley/history/texts", `${"b".repeat(64)}.md`);
    for (const file of [orphan, fresh]) await writeFile(file, "x");
    await utimes(orphan, 1, 1);
    await store.history.tidy(root);
    const now = await texts();
    expect(now).not.toContain(orphan);
    expect(now).toContain(fresh);
    expect(await told("a.md")).toEqual(["found: one"]);
  });
});

it.each([1, 3, 50])("tells an agent a current version when others write at that moment, %i times", async (times) => {
  await put("a.md", "mine");
  const other = await DocStore.open(root);
  const hold = History.prototype.hold;
  let left = times;
  const spy = vi.spyOn(History.prototype, "hold").mockImplementation(async function (this: History, file: string) {
    if (left > 0) {
      left -= 1;
      await put("a.md", `theirs ${left}`);
      await other.noteDisk("a.md");
    }
    return hold.call(this, file);
  });
  const version = await store.current("a.md").finally(() => spy.mockRestore());
  expect(version).not.toBeNull();
  // It is a text that was really there, and it can be asked for again.
  expect((await store.version("a.md", version!.id)).markdown).toMatch(/^(mine|theirs)/);
});
