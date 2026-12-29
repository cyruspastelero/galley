import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { configFolder } from "../confluence/config-folder.js";
import { withConfigLock } from "../confluence/moves-lock.js";
import { isAgentName, isLine, isLiveEdit, LIVE_TTL_MS, type LiveEdit, MAX_LIVE_EDITS } from "../core/live.js";
import { writeWhole } from "./history-files.js";
import { DocStore, isDocPath, StoreError } from "./store.js";

interface Receipt {
  id: string;
  expiresAt: number;
}

/** The ID and absolute path belong only to this account. Neither goes to a browser. */
interface Report extends Receipt {
  file: string;
  agent: string;
  line: number | null;
}

const MAX_BYTES = 1024 * 1024;
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const unreadable = () => new StoreError("unreadable", "Galley cannot read its live edits file.");
const hasCode = (error: unknown, ...codes: string[]) => error instanceof Error && "code" in error && codes.includes(String(error.code));

export function liveFile(): string {
  return join(configFolder(), "live.json");
}

function docPath(root: string, file: string): string {
  return relative(root, file).split(sep).join("/");
}

/** Windows may change the drive letter's case. Keep every directory and filename exact. */
function samePath(a: string, b: string): boolean {
  return a === b || (sep === "\\" && /^[a-z]:\\/i.test(a) && a[0]!.toUpperCase() === b[0]?.toUpperCase() && a.slice(1) === b.slice(1));
}

/** Check that this is a real document, without reading its text or adding to its history. */
async function documentFile(input: string): Promise<string> {
  const file = resolve(input);
  const root = parse(file).root;
  const path = docPath(root, file);
  if (!isDocPath(path) || /[\\\p{Cc}]/u.test(path) || input.endsWith(sep)) {
    throw new StoreError("invalid", "Choose a visible Markdown document.");
  }
  const store = await DocStore.open(root);
  const actual = await store.resolveFile(path);
  // macOS puts /tmp and /var under /private even when a command uses the short spelling.
  if (samePath(actual, file) || (process.platform === "darwin" && /^\/(tmp|var)\//.test(file) && actual === "/private" + file)) return actual;
  throw new StoreError("invalid", "Use the document itself instead of a link to it.");
}

function isReport(value: unknown, now: number): value is Report {
  if (!value || typeof value !== "object") return false;
  const { id, file, agent, line, expiresAt } = value as Partial<Report>;
  if (typeof id !== "string" || !ID.test(id) || typeof file !== "string" || !isAbsolute(file) || file !== resolve(file)) return false;
  const path = docPath(parse(file).root, file);
  return isDocPath(path) && isLiveEdit({ agent, path, line, expiresAt }) &&
    typeof expiresAt === "number" && now < expiresAt && expiresAt <= now + LIVE_TTL_MS;
}

async function checkFolder(): Promise<void> {
  try {
    if (!(await lstat(configFolder())).isDirectory()) throw unreadable();
  } catch (error: unknown) {
    if (!hasCode(error, "ENOENT")) throw error;
  }
}

async function reports(): Promise<Report[]> {
  try {
    const file = liveFile();
    // O_NOFOLLOW is not available everywhere. An atomic update can replace one regular file with another before open.
    if (!(await lstat(file)).isFile()) throw unreadable();
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > MAX_BYTES) throw unreadable();
      const data: unknown = JSON.parse(await handle.readFile("utf8"));
      if (!Array.isArray(data) || data.length > MAX_LIVE_EDITS) throw unreadable();
      const now = Date.now();
      return data.filter((value): value is Report => isReport(value, now));
    } finally {
      await handle.close();
    }
  } catch (error: unknown) {
    if (hasCode(error, "ENOENT")) return [];
    if (error instanceof SyntaxError || hasCode(error, "ELOOP", "ENOTDIR", "ENXIO")) throw unreadable();
    throw error;
  }
}

/** Only this workspace sees the report. A file can disappear or become a link after the agent starts. */
async function visible(store: DocStore, { file, agent, line, expiresAt }: Report): Promise<LiveEdit | null> {
  const path = docPath(store.root, file);
  const edit = { agent, path, line, expiresAt };
  if (!isLiveEdit(edit) || !isDocPath(path)) return null;
  try {
    return samePath(await store.resolveFile(path), file) && expiresAt > Date.now() ? edit : null;
  } catch (error: unknown) {
    if (error instanceof StoreError || hasCode(error, "ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "ENAMETOOLONG")) return null;
    throw error;
  }
}

/** Running workspaces keep their original canonical root, even if the folder later becomes a link. */
export async function readLiveEdits(root: string | DocStore): Promise<LiveEdit[]> {
  try {
    await checkFolder();
    const entries = await reports();
    if (!entries.length) return [];
    const store = typeof root === "string" ? await DocStore.open(root) : root;
    const edits = await Promise.all(entries.map((entry) => visible(store, entry)));
    return edits.filter((edit) => edit !== null);
  } catch (error: unknown) {
    // A damaged status file must not stop the workspace from opening or show stale activity.
    if (error instanceof StoreError && error.code === "unreadable") return [];
    throw error;
  }
}

/** Each writer sees the last complete list. Expired entries fall out on the next write. */
async function change<T>(work: (entries: Report[]) => Promise<T>): Promise<T> {
  await checkFolder();
  return withConfigLock("live", async () => {
    const entries = await reports();
    const result = await work(entries);
    const text = JSON.stringify(entries) + "\n";
    if (Buffer.byteLength(text) > MAX_BYTES) throw new StoreError("conflict", "The live edits file is full.");
    await writeWhole(liveFile(), text);
    return result;
  });
}

export async function startLiveEdit(file: string, agent: string, line: number | null = null): Promise<Receipt> {
  if (!isAgentName(agent) || !(line === null || isLine(line))) throw new StoreError("invalid", "Check the agent name and line number.");
  const actual = await documentFile(file);
  return change(async (entries) => {
    if (entries.length >= MAX_LIVE_EDITS) throw new StoreError("conflict", "Too many live edits. Finish one or wait for it to expire.");
    const receipt = { id: randomUUID(), expiresAt: Date.now() + LIVE_TTL_MS };
    entries.push({ ...receipt, file: actual, agent, line });
    return receipt;
  });
}

export async function updateLiveEdit(id: string, line?: number): Promise<Receipt> {
  if (!ID.test(id) || (line !== undefined && !isLine(line))) throw new StoreError("invalid", "Check the live edit ID and line number.");
  return change(async (entries) => {
    const report = entries.find((entry) => entry.id === id);
    if (report) await documentFile(report.file);
    const now = Date.now();
    if (!report || report.expiresAt <= now) throw new StoreError("missing", "This live edit ended or expired. Start a new one.");
    if (line !== undefined) report.line = line;
    report.expiresAt = now + LIVE_TTL_MS;
    return { id, expiresAt: report.expiresAt };
  });
}

export async function finishLiveEdit(id: string): Promise<void> {
  if (!ID.test(id)) throw new StoreError("invalid", "Check the live edit ID.");
  return change(async (entries) => {
    const index = entries.findIndex((entry) => entry.id === id);
    if (index >= 0) entries.splice(index, 1);
  });
}
