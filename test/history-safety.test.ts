import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashText } from "../src/core/parse.js";
import { DocStore } from "../src/server/store.js";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
let around: string;
let root: string;
beforeEach(async () => {
  around = await realpath(await mkdtemp(join(tmpdir(), "galley-history-safety-")));
  root = join(around, "docs");
  await mkdir(root);
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(around, { recursive: true, force: true });
});

/** Every file and folder, with what is in it and when it changed. */
async function stateOf(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return Promise.all(entries.map(async (entry) => {
    const file = join(entry.parentPath, entry.name);
    return `${file} ${(await lstat(file)).mtimeMs} ${entry.isFile() ? await readFile(file, "utf8") : ""}`;
  })).then((lines) => lines.sort());
}

/** A folder that looks like a history, with old files that nothing needs. */
async function lookalike(home: string, path: string): Promise<void> {
  const [texts, doc] = [join(home, ".galley/history/texts"), join(home, ".galley/history/docs", sha(path).slice(0, 32))];
  for (const folder of [texts, doc]) await mkdir(folder, { recursive: true });
  await writeFile(join(texts, `${sha("secret")}.md`), "secret");
  await writeFile(join(texts, `${"a".repeat(64)}.md`), "somebody's old file");
  await writeFile(join(texts, "notes.md"), "not Galley's");
  await writeFile(join(doc, "0mjabcdef0000.json"), JSON.stringify({ path, by: "found", hash: sha("secret"), size: 6 }));
  for (const file of await readdir(texts)) await utimes(join(texts, file), 1, 1);
}

describe("a link in the history that leads out of the docs folder", () => {
  const LEVELS = [".galley", ".galley/history", ".galley/history/docs", ".galley/history/texts", `.galley/history/docs/${sha("a.md").slice(0, 32)}`];
  for (const level of LEVELS) {
    it(`nothing is read, written or removed through ${level.replace(/[0-9a-f]{32}/, "one doc")}`, async () => {
      const outside = join(around, "elsewhere");
      await lookalike(outside, "a.md");
      // The other levels are real, and as Galley would have left them.
      await lookalike(root, "a.md");
      await rm(join(root, level), { recursive: true });
      await symlink(join(outside, level), join(root, level));
      const before = await stateOf(outside);

      const store = await DocStore.open(root);
      await writeFile(join(root, "a.md"), "one");
      const versions = await store.versions("a.md");
      if (!level.endsWith("texts")) expect(versions).toEqual([]);
      for (const { id } of versions) await expect(store.version("a.md", id)).rejects.toMatchObject({ code: "missing" });
      await store.noteDisk("a.md");
      await store.save("a.md", "two", hashText("one"), "edited");
      await store.rename("a.md", "b.md");
      // The trash is in ".galley" too, and refuses a link by itself.
      await store.trash("b.md").catch((error: unknown) => expect(error).toMatchObject({ code: "invalid" }));
      await store.history.tidy(root);
      await store.settled();
      expect(await stateOf(outside)).toEqual(before);
    });
  }

  it("is not followed when it is put there while Galley runs", async () => {
    const outside = join(around, "elsewhere");
    await lookalike(outside, "a.md");
    const store = await DocStore.open(root);
    await writeFile(join(root, "a.md"), "one");
    await store.noteDisk("a.md");
    await rm(join(root, ".galley/history/texts"), { recursive: true });
    await symlink(join(outside, ".galley/history/texts"), join(root, ".galley/history/texts"));
    const before = await stateOf(outside);
    await writeFile(join(root, "a.md"), "secret");
    await store.noteDisk("a.md");
    await store.history.tidy(root);
    expect(await stateOf(outside)).toEqual(before);
  });
});

it("only files with names that Galley gives are ever deleted", async () => {
  await lookalike(root, "a.md");
  const texts = join(root, ".galley/history/texts");
  const own = ".3afe49cb-8c1c-4a70-b382-608fa5cd70fd.tmp";
  for (const name of [own, ".other.tmp", `${"a".repeat(64)}.md.bak`]) {
    await writeFile(join(texts, name), "x");
    await utimes(join(texts, name), 1, 1);
  }
  await (await DocStore.open(root)).history.tidy(root);
  expect((await readdir(texts)).sort()).toEqual([".other.tmp", `${"a".repeat(64)}.md.bak`, `${sha("secret")}.md`, "notes.md"].sort());
});

describe("a history above the folder that was opened", () => {
  beforeEach(async () => {
    await lookalike(around, "docs/a.md");
    for (const folder of [around, join(around, ".galley"), join(around, ".galley/history")]) await chmod(folder, 0o700);
    await writeFile(join(root, "a.md"), "private");
  });
  const told = async (): Promise<boolean> => (await stateOf(join(around, ".galley"))).some((line) => line.endsWith(" private"));
  const note = async (): Promise<number> => {
    const store = await DocStore.open(root);
    const found = (await store.versions("a.md")).length;
    await store.noteDisk("a.md");
    return found;
  };

  it("is used when it is the reader's own", async () => {
    expect(await note()).toBe(1);
    expect(await told()).toBe(true);
  });

  for (const level of ["", ".galley", ".galley/history"]) {
    for (const mode of [0o777, 0o770]) {
      it(`gets no copy when others can write to ${level || "the folder it is in"} (${mode.toString(8)})`, async () => {
        await chmod(join(around, level), mode);
        expect(await note()).toBe(0);
        expect(await told()).toBe(false);
        expect(await (await DocStore.open(root)).versions("a.md")).toHaveLength(1);
      });
    }
  }

  it("gets no copy when it belongs to somebody else", async () => {
    vi.spyOn(process, "getuid").mockReturnValue(process.getuid!() + 1);
    expect(await note()).toBe(0);
    expect(await told()).toBe(false);
  });
});

it("a version is only ever looked up by an id of the right form", async () => {
  await lookalike(root, "a.md");
  await writeFile(join(root, "a.md"), "one");
  const store = await DocStore.open(root);
  for (const id of ["../../../secret", "0mjabcdef0000.json", "", "0MJABCDEF0000", `${"a".repeat(64)}`]) {
    await expect(store.version("a.md", id)).rejects.toMatchObject({ code: "missing" });
    await expect(store.since("a.md", id)).rejects.toMatchObject({ code: "missing" });
    await expect(store.restore("a.md", id, hashText("one"))).rejects.toMatchObject({ code: "missing" });
  }
  expect((await store.version("a.md", "0mjabcdef0000")).markdown).toBe("secret");
});
