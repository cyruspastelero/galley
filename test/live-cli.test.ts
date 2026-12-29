import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LIVE_TTL_MS, MAX_LIVE_EDITS } from "../src/core/live.js";
import { finishLiveEdit, liveFile, readLiveEdits, startLiveEdit, updateLiveEdit } from "../src/server/live.js";
import { DocStore } from "../src/server/store.js";
import { compiled } from "./build-once.js";

const COMMAND = compiled("cli/main.js");
const path = "Plans/Team #2.md";
let root: string;
let docs: string;
let file: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "galley-live-")));
  vi.stubEnv("XDG_CONFIG_HOME", join(root, ".config"));
  docs = join(root, "docs");
  file = join(docs, path);
  await mkdir(join(docs, "Plans"), { recursive: true });
  await writeFile(file, "# Team\n");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

async function live(...args: string[]) {
  const { code, out } = await new Promise<{ code: number; out: string }>((done) => {
    execFile(process.execPath, [COMMAND, "live", ...args, "--json"], { cwd: docs, env: { ...process.env, HOME: root } }, (error, out) =>
      done({ code: error ? 1 : 0, out }),
    );
  });
  return { code, json: JSON.parse(out) as Record<string, unknown> };
}

it("starts, renews and finishes a live edit from a copied document ID without opening the app", async () => {
  const started = await live("start", pathToFileURL(file).href, "--agent", "Codex", "--line", "18");
  expect(started).toEqual({ code: 0, json: { id: expect.any(String), expiresAt: expect.any(Number) } });
  const id = String(started.json.id);
  expect(await readLiveEdits(docs)).toEqual([{ agent: "Codex", path, line: 18, expiresAt: started.json.expiresAt }]);
  expect(await live("update", id, "--line", "20")).toEqual({ code: 0, json: { id, expiresAt: expect.any(Number) } });
  expect(await readLiveEdits(docs)).toMatchObject([{ agent: "Codex", path, line: 20 }]);
  expect(await live("finish", id)).toEqual({ code: 0, json: { finished: true } });
  expect(await live("finish", id)).toEqual({ code: 0, json: { finished: true } });
  expect(await readLiveEdits(docs)).toEqual([]);
  expect(await readdir(docs)).toEqual(["Plans"]);
  expect(await readFile(file, "utf8")).toBe("# Team\n");
});

it("keeps simultaneous agents on the same document independent, even with the same name", async () => {
  const [first, second] = await Promise.all([live("start", path, "--agent", "Codex"), live("start", path, "--agent", "Codex", "--line", "3")]);
  expect(first.code).toBe(0);
  expect(second.code).toBe(0);
  expect(first.json.id).not.toEqual(second.json.id);
  expect((await readLiveEdits(docs)).map((edit) => edit.line)).toEqual(expect.arrayContaining([null, 3]));
  if (process.platform !== "win32") expect((await stat(liveFile())).mode & 0o777).toBe(0o600);
  await Promise.all([finishLiveEdit(String(first.json.id)), updateLiveEdit(String(second.json.id))]);
  expect(await readLiveEdits(docs)).toMatchObject([{ agent: "Codex", path, line: 3 }]);
});

it("renews a report without changing its line, forgets it on expiry and lets the agent finish late", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const started = await startLiveEdit(file, "Claude Code", 8);
  expect(started.expiresAt).toBe(Date.now() + LIVE_TTL_MS);
  vi.setSystemTime(started.expiresAt - 1);
  const renewed = await updateLiveEdit(started.id);
  expect(renewed).toEqual({ id: started.id, expiresAt: Date.now() + LIVE_TTL_MS });
  vi.setSystemTime(started.expiresAt);
  expect(await readLiveEdits(docs)).toEqual([{ agent: "Claude Code", path, line: 8, expiresAt: renewed.expiresAt }]);
  vi.setSystemTime(renewed.expiresAt);
  expect(await readLiveEdits(docs)).toEqual([]);
  await expect(updateLiveEdit(started.id)).rejects.toMatchObject({ code: "missing" });
  await finishLiveEdit(started.id);
  expect(JSON.parse(await readFile(liveFile(), "utf8"))).toEqual([]);
});

it("does not revive an edit that expired while checking the document", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const started = await startLiveEdit(file, "Codex", 7);
  vi.setSystemTime(started.expiresAt - 1);
  const resolveFile = DocStore.prototype.resolveFile;
  const check = vi.spyOn(DocStore.prototype, "resolveFile").mockImplementationOnce(async function (this: DocStore, path) {
    const actual = await resolveFile.call(this, path);
    vi.setSystemTime(started.expiresAt);
    return actual;
  });
  try {
    await expect(updateLiveEdit(started.id, 8)).rejects.toMatchObject({ code: "missing" });
    expect(check).toHaveBeenCalledOnce();
    expect(await readLiveEdits(docs)).toEqual([]);
  } finally {
    check.mockRestore();
  }
});

it("shows only visible files inside the canonical workspace, without private IDs or absolute paths", async () => {
  await mkdir(join(root, "docs-backup"));
  const other = join(root, "docs-backup", "Other.md");
  await writeFile(other, "");
  await startLiveEdit(other, "Other");
  const local = file.replace(/^[a-z](?=:\\)/i, (letter) => letter === letter.toUpperCase() ? letter.toLowerCase() : letter.toUpperCase());
  const started = await startLiveEdit(local, "Søren");
  await symlink(docs, join(root, "alias"), "dir");
  expect(await readLiveEdits(join(root, "alias"))).toEqual([{ agent: "Søren", path, line: null, expiresAt: started.expiresAt }]);
  expect(await readLiveEdits(join(docs, "Plans"))).toEqual([{ agent: "Søren", path: "Team #2.md", line: null, expiresAt: started.expiresAt }]);
  await rename(file, file + ".old");
  expect(await readLiveEdits(docs)).toEqual([]);
  await symlink(other, file);
  expect(await readLiveEdits(docs)).toEqual([]);
  await expect(updateLiveEdit(started.id)).rejects.toBeDefined();
  await finishLiveEdit(started.id);
  expect(await readLiveEdits(root)).toMatchObject([{ path: "docs-backup/Other.md" }]);
});

it("keeps a running app on its original workspace when the folder becomes a link to another one", async () => {
  const store = await DocStore.open(docs);
  await startLiveEdit(file, "Codex");
  const other = join(root, "another");
  await rename(docs, other);
  await startLiveEdit(join(other, path), "Another");
  await symlink(other, docs, "dir");
  expect(await readLiveEdits(store)).toEqual([]);
  expect(await readLiveEdits(docs)).toMatchObject([{ agent: "Another", path }]);
});

it("rejects agent instructions, hidden paths, directories and links instead of reporting another file", async () => {
  await mkdir(join(docs, ".galley"));
  await mkdir(join(docs, "node_modules"));
  await mkdir(join(docs, "folder.md"));
  for (const name of ["AGENTS.md", ".galley/draft.md", "node_modules/doc.md", "data.txt"]) {
    await writeFile(join(docs, name), "");
  }
  await symlink(file, join(docs, "alias.md"));
  await symlink(join(docs, "Plans"), join(docs, "alias"), "dir");
  for (const name of ["AGENTS.md", ".galley/draft.md", "node_modules/doc.md", "data.txt", "folder.md", "alias.md", "alias/Team #2.md"]) {
    await expect(startLiveEdit(join(docs, name), "Codex")).rejects.toBeDefined();
  }
  await expect(startLiveEdit(join(docs, "new.md"), "Codex")).rejects.toMatchObject({ code: "missing" });
  expect(await readLiveEdits(docs)).toEqual([]);
});

it("rejects bad flags, unreadable labels and invalid lines without changing any report", async () => {
  const { id } = await startLiveEdit(file, "Codex");
  for (const args of [
    ["start", path], ["start", path, "--agent", "Bad\nname"], ["start", "file://remote/docs/test.md", "--agent", "Codex"],
    ["update", id, "--agent", "Other"], ["update", id, "--line", "0"], ["update", id, "--line", "1.5"],
    ["finish", id, "--line", "2"], ["finish", id, "--site", "example.org"], ["finish", id, "extra"],
  ]) {
    expect(await live(...args)).toMatchObject({ code: 1, json: { error: { code: "usage" } } });
  }
  expect(await readLiveEdits(docs)).toMatchObject([{ agent: "Codex", path, line: null }]);
});

it("bounds the shared registry and reuses space left by expired reports", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  for (let i = 0; i < MAX_LIVE_EDITS; i++) await startLiveEdit(file, "Codex");
  await expect(startLiveEdit(file, "Another")).rejects.toMatchObject({ code: "conflict" });
  expect(await readLiveEdits(docs)).toHaveLength(MAX_LIVE_EDITS);
  vi.setSystemTime(Date.now() + LIVE_TTL_MS);
  await startLiveEdit(file, "Another");
  expect(await readLiveEdits(docs)).toMatchObject([{ agent: "Another" }]);
  expect(JSON.parse(await readFile(liveFile(), "utf8"))).toHaveLength(1);
});

it("ignores invalid reports and never follows a registry link", async () => {
  await startLiveEdit(file, "Codex");
  const [valid] = JSON.parse(await readFile(liveFile(), "utf8"));
  await writeFile(liveFile(), JSON.stringify([null, { ...valid, line: -1 }, { ...valid, agent: "bad\nname" }, { ...valid, file: "outside.md" }, valid]));
  expect(await readLiveEdits(docs)).toEqual([{ agent: "Codex", path, line: null, expiresAt: valid.expiresAt }]);
  const target = join(root, "private.json");
  await rename(liveFile(), target);
  await symlink(target, liveFile());
  expect(await readLiveEdits(docs)).toEqual([]);
  await expect(startLiveEdit(file, "Claude")).rejects.toBeDefined();
  expect(await realpath(liveFile())).toBe(target);
});

it("rejects a directory at the registry path before trying to open it", async () => {
  await mkdir(liveFile(), { recursive: true });
  await chmod(liveFile(), 0o000);
  try {
    expect(await readLiveEdits(docs)).toEqual([]);
    await expect(startLiveEdit(file, "Codex")).rejects.toMatchObject({ code: "unreadable" });
  } finally {
    await chmod(liveFile(), 0o700);
  }
});
