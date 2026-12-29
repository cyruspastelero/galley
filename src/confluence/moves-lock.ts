import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { StoreError } from "../server/store.js";
import { configFolder } from "./config-folder.js";

const WAIT_MS = 25;
const LONGEST_WAIT_MS = 60_000;
/** Longer than it takes to look at one small file. */
const STALE_GUARD_MS = 10_000;

const isMoving = new AsyncLocalStorage<true>();

const hasCode = (error: unknown, code: string): boolean => error instanceof Error && "code" in error && error.code === code;

/**
 * Moves take turns, also those of other processes: each one reads which docs there are and then changes links in all of
 * them, so two at once would write addresses that the other just made wrong. Every folder shares one lock, because the
 * folder one agent works in can be inside that of another.
 */
export async function oneMoveAtATime<T>(work: () => Promise<T>): Promise<T> {
  if (isMoving.getStore()) return work();
  return withConfigLock("moves", () => isMoving.run(true, work));
}

/** Independent locks for each kind of change, with the same stale-process checks. */
export async function withConfigLock<T>(name: "moves" | "open" | "live", work: () => Promise<T>): Promise<T> {
  const lock = join(configFolder(), name + ".lock");
  await acquire(lock, name);
  try {
    return await work();
  } finally {
    await rm(lock, { force: true });
  }
}

async function acquire(lock: string, name: string): Promise<void> {
  await mkdir(configFolder(), { recursive: true, mode: 0o700 });
  const mine = JSON.stringify({ id: randomUUID(), pid: process.pid });
  const timeout = name === "live" ? 3_000 : LONGEST_WAIT_MS;
  for (const start = Date.now(); Date.now() - start < timeout; await sleep(WAIT_MS)) {
    try {
      await writeFile(lock, mine, { flag: "wx", mode: 0o600 });
      return;
    } catch (error: unknown) {
      if (!hasCode(error, "EEXIST")) throw error;
    }
    if (await isLeftBehind(lock)) await clear(lock);
  }
  if (name === "open") throw new StoreError("conflict", "Galley is still opening a folder. Try again in a minute.");
  if (name === "live") throw new StoreError("conflict", "Galley is still updating live edits. Try again in a moment.");
  throw new StoreError("conflict", "Another Galley is still moving docs. Nothing was moved. Try again in a minute.");
}

/** True when the process that made it has ended. A file that is still being written says nothing yet. */
async function isLeftBehind(lock: string): Promise<boolean> {
  const text = await readFile(lock, "utf8").catch(() => "");
  const pid = Number(/"pid":(\d+)/.exec(text)?.[1] ?? 0);
  if (!pid) return (await age(lock)) > STALE_GUARD_MS;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error: unknown) {
    return hasCode(error, "ESRCH");
  }
}

/** Only one at a time looks again and removes it. Otherwise a second one could remove the lock that the first then took. */
async function clear(lock: string): Promise<void> {
  const guard = `${lock}.clearing`;
  try {
    await mkdir(guard);
  } catch (error: unknown) {
    if (!hasCode(error, "EEXIST")) throw error;
    if ((await age(guard)) > STALE_GUARD_MS) await rm(guard, { recursive: true, force: true });
    return;
  }
  try {
    if (await isLeftBehind(lock)) await rm(lock, { force: true });
  } finally {
    await rm(guard, { recursive: true, force: true });
  }
}

const age = (path: string): Promise<number> => stat(path).then(({ mtimeMs }) => Date.now() - mtimeMs, () => 0);
