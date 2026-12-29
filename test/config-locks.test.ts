import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configFolder } from "../src/confluence/config-folder.js";
import { PageLinks } from "../src/confluence/links.js";
import { type MirrorRecord, Mirrors } from "../src/confluence/mirrors.js";

let root: string;
const mirror: MirrorRecord = {
  folder: "confluence", site: "acme.atlassian.net", accountId: "sam", spaceId: "7", spaceKey: "~sam", spaceName: "Sam",
  homeId: null, isSynced: true, isReady: true, lastSyncedAt: null, error: null, errorCode: null, nodes: [], conflicts: [], running: null,
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "galley-locks-"));
  vi.stubEnv("XDG_CONFIG_HOME", join(root, ".config"));
  await mkdir(configFolder(), { recursive: true });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe.each(["pages", "mirrors"])("%s.lock", (name) => {
  const lock = () => join(configFolder(), name + ".lock");
  const change = () => name === "pages" ? new PageLinks(root).add("plan.md") : new Mirrors().change(root, () => mirror);
  const check = async () => {
    if (name === "pages") expect(await new PageLinks(root).added()).toContain("plan.md");
    else expect(await new Mirrors().of(root)).toEqual(mirror);
  };

  it("waits for a live writer even when its lock is more than ten seconds old", async () => {
    const owner = JSON.stringify({ id: "paused", pid: process.pid });
    await writeFile(lock(), owner);
    await utimes(lock(), 1, 1);
    // Observe the real process check instead of guessing how soon the second writer runs.
    const kill = process.kill;
    const checked = new Promise<void>((done) => {
      vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
        const alive = kill(pid, signal);
        if (pid === process.pid && signal === 0) done();
        return alive;
      });
    });
    const writing = change();
    try {
      await Promise.race([checked, writing]);
      expect(await readFile(lock(), "utf8")).toBe(owner);
    } finally {
      await rm(lock(), { force: true });
      await writing;
    }
    await check();
  });

  it("leaves an older Galley's lock folder intact and reports a conflict", async () => {
    await mkdir(lock());
    await writeFile(join(lock(), "owner"), "working");
    await utimes(lock(), 1, 1);
    const blocked = change();
    await expect(blocked).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining(name + ".lock") });
    await expect(blocked).rejects.not.toThrow(configFolder());
    if (name === "pages") await expect(new PageLinks(root).claim("plan.md")).rejects.toMatchObject({ code: "conflict" });
    expect(await readFile(join(lock(), "owner"), "utf8")).toBe("working");
  });

  it("takes over after a different process exits", async () => {
    const { pid, status } = spawnSync(process.execPath, ["-e", ""]);
    expect(status).toBe(0);
    await writeFile(lock(), JSON.stringify({ id: "gone", pid }));
    await change();
    await check();
  });
});

it("keeps the new page claim if an earlier writer releases its claim again", async () => {
  const links = new PageLinks(root);
  const first = await links.claim("plan.md");
  await first!();
  const next = await new PageLinks(root).claim("plan.md");
  await first!();
  expect(await links.claim("plan.md")).toBeNull();
  await next!();
  const last = await links.claim("plan.md");
  expect(last).toBeTypeOf("function");
  await last!();
});
