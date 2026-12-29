import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { configFolder } from "./config-folder.js";
import { PublishError } from "./publish.js";
import type { SpaceNode } from "./space-tree.js";

export interface StoredConflict {
  pageId: string;
  /** In the mirror folder. */
  path: string;
  title: string;
  reason: string;
  /** True when both sides moved it. */
  isMoved: boolean;
}
/** A folder of docs that copies the personal space of one account. */
export interface MirrorRecord {
  /** Name of the folder inside the docs root. */
  folder: string;
  site: string;
  accountId: string;
  spaceId: string;
  spaceKey: string;
  spaceName: string;
  homeId: string | null;
  isSynced: boolean;
  /** False until the docs that were linked before are in the mirror. */
  isReady: boolean;
  lastSyncedAt: string | null;
  error: string | null;
  errorCode: string | null;
  /** The space as it was at the last sync. `parentId` is where both sides last agreed the page is. */
  nodes: SpaceNode[];
  conflicts: StoredConflict[];
  running: Claim | null;
}
interface Claim {
  id: string;
  pid: number;
  startedAt: number;
  isSync: boolean;
}
type Records = Readonly<Record<string, MirrorRecord>>;
export interface FoundMirror {
  /** The docs root the mirror was made in. */
  root: string;
  /** Absolute path of the mirror folder. */
  folder: string;
  record: MirrorRecord;
}

export const DEFAULT_FOLDER = "confluence";
const LOCK_ATTEMPTS = 200;
const LOCK_WAIT_MS = 25;
const STALE_LOCK_MS = 10_000;
const CLAIM_WAIT_MS = 200;
/** Another program can get the number of one that crashed. */
const STALE_CLAIM_MS = 6 * 60 * 60_000;
/** Claims held by this process, to tell them from those of a crashed one that had the same number. */
const held = new Set<string>();

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function isRecord(value: unknown): value is MirrorRecord {
  if (typeof value !== "object" || value === null) return false;
  const { folder, site, accountId, spaceId, spaceKey, isSynced, nodes, conflicts } = value as Partial<Record<keyof MirrorRecord, unknown>>;
  const areText = [folder, site, accountId, spaceId, spaceKey].every((item) => typeof item === "string" && item !== "");
  return areText && /^[\w-]+$/.test(String(folder)) && typeof isSynced === "boolean" && Array.isArray(nodes) && Array.isArray(conflicts);
}

export function isWithin(file: string, folder: string): boolean {
  const path = relative(folder, file);
  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

export function isRunning({ running }: Pick<MirrorRecord, "running">): boolean {
  if (!running) return false;
  if (running.pid === process.pid) return held.has(running.id);
  if (Date.now() - running.startedAt > STALE_CLAIM_MS) return false;
  try {
    process.kill(running.pid, 0);
    return true;
  } catch (error: unknown) {
    return hasCode(error, "EPERM");
  }
}

/** Which folders are mirrors. Kept in the config folder, because it decides what may leave this computer. */
export class Mirrors {
  private readonly folder = configFolder();
  private readonly file = join(this.folder, "mirrors.json");
  private readonly lock = join(this.folder, "mirrors.lock");

  /** By the real path of the docs root. */
  async all(): Promise<Records> {
    try {
      const data: unknown = JSON.parse(await readFile(this.file, "utf8"));
      if (typeof data === "object" && data !== null && !Array.isArray(data) && Object.values(data).every(isRecord)) return data as Records;
      throw new Error("It does not hold what Galley wrote there.");
    } catch (error: unknown) {
      if (hasCode(error, "ENOENT")) return {};
      // Taking a damaged file for an empty one would let docs that are local only be published.
      const reason = error instanceof Error ? error.message : String(error);
      throw new PublishError("damaged", `Galley cannot read ${this.file}, which says what may go to Confluence, so nothing is synced or published. Repair or delete it. ${reason}`);
    }
  }

  /** What a damaged file still says about the mirror, so the app can go on showing which docs were in it. */
  async salvage(): Promise<{ folder: string; site: string }> {
    const text = await readFile(this.file, "utf8").catch(() => "");
    return {
      folder: /"folder":\s*"([\w-]+)"/.exec(text)?.[1] ?? DEFAULT_FOLDER,
      site: /"site":\s*"([a-z0-9-]+\.atlassian\.net)"/.exec(text)?.[1] ?? "",
    };
  }

  async of(root: string): Promise<MirrorRecord | null> {
    const all = await this.all();
    return Object.hasOwn(all, root) ? (all[root] ?? null) : null;
  }

  /** `update` gets the record as it is now, and may return it unchanged. Null removes it. */
  async change(root: string, update: (record: MirrorRecord | null) => MirrorRecord | null): Promise<MirrorRecord | null> {
    await mkdir(this.folder, { recursive: true, mode: 0o700 });
    await this.acquire();
    try {
      const all = await this.all();
      const before = Object.hasOwn(all, root) ? (all[root] ?? null) : null;
      const after = update(before);
      if (after === before) return after;
      const temporary = join(this.folder, `.mirrors-${randomUUID()}.tmp`);
      await writeFile(temporary, `${JSON.stringify(Object.fromEntries([...Object.entries(all).filter(([key]) => key !== root), ...(after ? [[root, after]] : [])]))}\n`, { mode: 0o600 });
      await rename(temporary, this.file);
      return after;
    } finally {
      await rm(this.lock, { recursive: true, force: true });
    }
  }

  async update(root: string, values: Partial<MirrorRecord>): Promise<void> {
    await this.change(root, (record) => record && { ...record, ...values });
  }

  /** Only one sync or push at a time, in the app and on the command line together. Null when the wait was too long. */
  async claim(root: string, isSync: boolean, waitMs: number): Promise<(() => Promise<void>) | null> {
    const claim: Claim = { id: randomUUID(), pid: process.pid, startedAt: Date.now(), isSync };
    held.add(claim.id);
    const until = Date.now() + waitMs;
    try {
      for (;;) {
        const record = await this.change(root, (current) => (current && !isRunning(current) ? { ...current, running: claim } : current));
        if (!record) throw new PublishError("no-mirror", "This folder has no copy of your Confluence space yet.");
        if (record.running?.id === claim.id) return () => this.release(root, claim.id);
        if (Date.now() >= until) break;
        await sleep(CLAIM_WAIT_MS);
      }
    } catch (error: unknown) {
      held.delete(claim.id);
      throw error;
    }
    held.delete(claim.id);
    return null;
  }

  private async release(root: string, id: string): Promise<void> {
    held.delete(id);
    await this.change(root, (record) => (record?.running?.id === id ? { ...record, running: null } : record));
  }

  private async acquire(): Promise<void> {
    for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt += 1) {
      try {
        await mkdir(this.lock);
        return;
      } catch (error: unknown) {
        if (!hasCode(error, "EEXIST")) throw error;
      }
      const age = await stat(this.lock).then((info) => Date.now() - info.mtimeMs, () => 0);
      if (age > STALE_LOCK_MS) await rm(this.lock, { recursive: true, force: true });
      else await sleep(LOCK_WAIT_MS);
    }
    throw new Error(`Another Galley is holding ${this.lock}. Close it, or delete that folder if none is running.`);
  }
}

/** One that crashed before anything was copied has no say yet. Starting or syncing goes on with it. */
export function isStarted(record: MirrorRecord): boolean {
  return record.isReady || isRunning(record);
}

function toFound(root: string, record: MirrorRecord): FoundMirror {
  return { root, folder: join(root, record.folder), record };
}

/** The mirror whose docs root this file or folder is in, or is. Looked up from the file, whichever folder Galley has open. */
export async function mirrorAbove(file: string): Promise<FoundMirror | null> {
  const all = await new Mirrors().all();
  for (let folder = file; ; folder = dirname(folder)) {
    const record = Object.hasOwn(all, folder) ? all[folder] : undefined;
    if (record && isStarted(record)) return toFound(folder, record);
    if (folder === dirname(folder)) return null;
  }
}

/** Mirrors in folders inside this one. */
export async function mirrorsBelow(folder: string): Promise<FoundMirror[]> {
  return Object.entries(await new Mirrors().all()).flatMap(([root, record]) => (isWithin(root, folder) && isStarted(record) ? [toFound(root, record)] : []));
}

/** Where a file is, both by its name and by where it leads when it is a link. */
async function placesOf(root: string, path: string): Promise<string[]> {
  const file = join(root, ...path.split("/"));
  const orMissing = (error: unknown): null => {
    if (hasCode(error, "ENOENT") || hasCode(error, "ENOTDIR") || hasCode(error, "ELOOP")) return null; // Nothing there to send.
    throw error;
  };
  const [folder, real] = await Promise.all([realpath(dirname(file)).catch(orMissing), realpath(file).catch(orMissing)]);
  return [folder ? join(folder, basename(file)) : file, ...(real ? [real] : [])];
}

/** From the folder Galley has open, only a mirror inside it can be used, or the one it is in itself. */
export function assertReachable(root: string, { folder, record }: FoundMirror): void {
  if (isWithin(folder, root) || root === folder || isWithin(root, folder)) return;
  throw new PublishError("local-only", `"${record.folder}" is outside the open folder.`);
}

export function assertAccount({ site, accountId, spaceName }: MirrorRecord, who: { site: string; accountId: string }): void {
  if (site !== who.site) throw new PublishError("wrong-site", `This folder copies "${spaceName}" on ${site}, but you are connected to ${who.site}.`);
  if (accountId !== who.accountId) {
    throw new PublishError("wrong-account", `This folder copies "${spaceName}", the personal space of another account. Connect with that account to sync or publish it.`);
  }
}

export function assertSynced({ isSynced }: MirrorRecord): void {
  if (!isSynced) throw new PublishError("unsynced", "Syncing with Confluence is off. Turn it on first.");
}

/**
 * Everything that sends a doc to Confluence asks here first. `root` is the folder Galley works in, and `path` a doc in it,
 * or null for the whole folder. Null when no mirror has a say. Otherwise `root` is a mirror that may be sent.
 */
export async function assertMaySend(root: string, path: string | null, who: { site: string; accountId: string }): Promise<MirrorRecord | null> {
  const places = path === null ? [root] : await placesOf(root, path);
  const mirrors = await Promise.all(places.map(mirrorAbove));
  const [found] = path === null && !mirrors[0] ? await mirrorsBelow(root) : mirrors.filter((mirror) => mirror !== null);
  if (!found) return null;
  const isInside = root === found.folder && (path === null || places.every((place) => isWithin(place, found.folder)));
  if (!isInside) {
    const subject = path === null ? "These docs stay" : "This doc stays";
    throw new PublishError("local-only", `${subject} on this computer. Only docs in "${found.record.folder}" go to Confluence. Add it there first.`);
  }
  assertAccount(found.record, who);
  assertSynced(found.record);
  return found.record;
}
