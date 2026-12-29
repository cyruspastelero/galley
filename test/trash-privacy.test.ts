import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { DocStore } from "../src/server/store.js";

let store: DocStore;
const git = (...args: string[]) => execFileSync("git", args, {
  cwd: store.root, encoding: "utf8", stdio: "pipe",
  env: { PATH: process.env["PATH"], SystemRoot: process.env["SystemRoot"], HOME: store.root, GIT_CONFIG_NOSYSTEM: "1" },
});

beforeEach(async () => {
  store = await DocStore.open(await mkdtemp(join(tmpdir(), "galley-trash-")));
  git("init", "--quiet");
  await store.create("private/notes.md", "# Notes");
});

afterEach(async () => {
  await store.settled();
  await rm(store.root, { recursive: true, force: true });
});

it("keeps deleted Markdown and backup copies out of a fresh Git repository", async () => {
  const older = join(store.root, ".galley/trash/older");
  await mkdir(older, { recursive: true });
  await writeFile(join(older, "old.md"), "An older deletion");
  const backup = await store.copyToTrash("private/notes.md");
  const deleted = await store.trash("private/notes.md");
  expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
  for (const path of [backup, deleted]) expect(await readFile(join(store.root, path), "utf8")).toBe("# Notes");
});

it.skipIf(process.platform === "win32")("leaves a linked ignore file alone and protects the new entry", async () => {
  const trash = join(store.root, ".galley/trash");
  await mkdir(trash, { recursive: true });
  const target = join(store.root, "rules.txt");
  await writeFile(target, "!*.md");
  await symlink(target, join(trash, ".gitignore"));
  const deleted = await store.trash("private/notes.md");
  expect(await readFile(target, "utf8")).toBe("!*.md");
  expect(await readlink(join(trash, ".gitignore"))).toBe(target);
  expect(git("status", "--porcelain", "--untracked-files=all")).not.toContain(deleted);
});

it("keeps existing user ignore rules unchanged even when they would include trashed Markdown", async () => {
  const trash = join(store.root, ".galley/trash");
  await mkdir(trash, { recursive: true });
  const rules = "!*.md";
  await writeFile(join(trash, ".gitignore"), rules);
  const deleted = await store.trash("private/notes.md");
  expect(await readFile(join(trash, ".gitignore"), "utf8")).toBe(rules);
  expect(git("status", "--porcelain", "--untracked-files=all")).not.toContain(deleted);
});

it("never puts ignore rules or trash through a redirected folder", async () => {
  await symlink(join(store.root, "private"), join(store.root, ".galley/trash"), "junction");
  await expect(store.trash("private/notes.md")).rejects.toMatchObject({ code: "invalid" });
  expect((await store.read("private/notes.md")).markdown).toBe("# Notes");
  await expect(readFile(join(store.root, "private/.gitignore"))).rejects.toMatchObject({ code: "ENOENT" });
});
