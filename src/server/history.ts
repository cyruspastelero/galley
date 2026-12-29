import { createHash, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, lutimes, mkdir, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import type { DocVersion, Fate, Writer } from "../core/types.js";
import { drop, type Entry, thin } from "./history-limits.js";

const FOLDER = [".galley", "history"] as const;
const TIDY_EVERY_MS = 24 * 60 * 60_000;
/** A text is written before the version that names it, perhaps by another process. */
const UNUSED_MS = 60 * 60_000;
/** Within this time, a change seen on disk and one that says who made it are the same change. */
const SAME_MS = 10_000;
const TIME_LENGTH = 9;
const ID = /^[0-9a-z]{13}$/;
const HASH = /^[0-9a-f]{64}$/;

const WORDS: Record<Writer | Fate, string> = {
  found: "First seen by Galley",
  disk: "Changed on disk",
  edited: "Edited in Galley",
  galley: "Changed by Galley",
  synced: "Synced from Confluence",
  restored: "Restored",
  moved: "Moved here from",
  left: "Moved to",
  trashed: "Moved to the trash",
  deleted: "Deleted on disk",
};
const FATES: ReadonlySet<string> = new Set<Fate>(["moved", "left", "trashed", "deleted"]);
const isOver = ({ by }: Entry): boolean => by !== "moved" && FATES.has(by);

interface Kept extends Entry {
  /** The folder whose history holds it. */
  home: string;
}

const hasCode = (error: unknown, code: string): boolean => error instanceof Error && "code" in error && error.code === code;
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const slashed = (path: string): string => path.split(sep).join("/");
/** Disks that ignore case know a doc by several names. */
const folderFor = (path: string): string => sha(path.normalize("NFKC").toUpperCase().toLowerCase()).slice(0, 32);

let last = 0;
/** Sorts by time, also for two versions in the same instant. */
function newId(): string {
  last = Math.max(last + 1, Date.now());
  return last.toString(36).padStart(TIME_LENGTH, "0") + (randomBytes(4).readUInt32BE() % 36 ** 4).toString(36).padStart(4, "0");
}

/** Null when it is not there. A link or a pipe is not something Galley put there. */
async function readPlain(file: string): Promise<string | null> {
  try {
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      return (await handle.stat()).isFile() ? await handle.readFile("utf8") : null;
    } finally {
      await handle.close();
    }
  } catch (error: unknown) {
    if (["ENOENT", "ENOTDIR", "ELOOP", "ENXIO"].some((code) => hasCode(error, code))) return null;
    throw error;
  }
}

/** Beside the file, then swapped, so nobody ever reads half of it. */
async function writeWhole(file: string, text: string): Promise<void> {
  const temporary = join(dirname(file), `.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, text, { flag: "wx", mode: 0o600 });
    await rename(temporary, file);
  } catch (error: unknown) {
    await rm(temporary, { force: true });
    throw error;
  }
}

const isFolder = (path: string): Promise<boolean> => lstat(path).then((info) => info.isDirectory(), () => false);

async function isHome(folder: string): Promise<boolean> {
  return (await isFolder(join(folder, FOLDER[0]))) && isFolder(join(folder, ...FOLDER));
}

function parseEntry(id: string, text: string | null): Entry | null {
  let data: unknown = null;
  try {
    data = JSON.parse(text ?? "null");
  } catch {
    return null; // Not something Galley wrote.
  }
  if (typeof data !== "object" || data === null) return null;
  const { by, hash, size, other } = data as Partial<Record<keyof Entry, unknown>>;
  if (typeof by !== "string" || !Object.hasOwn(WORDS, by) || typeof hash !== "string" || !HASH.test(hash) || typeof size !== "number") return null;
  const isInside = typeof other === "string" && other.split("/").every((part) => part !== "" && !part.startsWith("."));
  return { id, time: parseInt(id.slice(0, TIME_LENGTH), 36), by: by as Entry["by"], hash, size, ...(isInside ? { other } : {}) };
}

/**
 * Every version of a doc that Galley saw, in `.galley/history`. Each text and each version is a file of its own that never
 * changes, so any number of processes can write at once without waiting for each other.
 *
 * It is a help, never a condition: what goes wrong here is told once, and the save goes on.
 */
export class History {
  /** Told once why old versions cannot be kept. */
  onProblem: (message: string) => void = (message) => void process.stderr.write(`galley: ${message}\n`);
  problem: string | null = null;
  private readonly known = new Map<string, Map<string, Entry | null>>();
  private readonly tidied = new Map<string, number>();
  private tidying: Promise<void> = Promise.resolve();

  /** `base` is the docs folder. It gets a history when there is none yet in the folders between a doc and the top. */
  constructor(private readonly base: string) {}

  /** The text of a doc as it is, before anything replaces it. The version that holds it, or null when it could not be kept. */
  seen(file: string, markdown: string): Promise<string | null> {
    return this.trying(async () => {
      const newest = (await this.entries(file)).at(-1);
      if (newest && !isOver(newest) && newest.hash === sha(markdown)) return newest.id;
      return this.add(file, markdown, newest ? "disk" : "found");
    });
  }

  /** The text of a doc after Galley changed it. */
  note(file: string, markdown: string, by: Writer): Promise<string | null> {
    return this.trying(async () => {
      const newest = (await this.entries(file)).at(-1);
      const isSame = newest && !isOver(newest) && newest.hash === sha(markdown);
      const isAnonymous = newest && (newest.by === "disk" || newest.by === "found") && Date.now() - newest.time < SAME_MS;
      return isSame && !isAnonymous ? newest.id : this.add(file, markdown, by);
    });
  }

  async moved(from: string, to: string, markdown: string): Promise<void> {
    await this.trying(async () => {
      let home = await this.homeOf(from);
      while (!to.startsWith(home + sep) && home !== dirname(home)) home = dirname(home);
      if (!(await isHome(home))) home = this.base;
      const [source, target] = [from, to].map((file) => slashed(relative(home, file))) as [string, string];
      const id = await this.add(to, markdown, "moved", source, home);
      if (folderFor(source) !== folderFor(target)) await this.add(from, markdown, "left", target, home);
      return id;
    });
  }

  async ended(file: string, by: "trashed" | "deleted"): Promise<void> {
    await this.trying(async () => {
      const newest = (await this.entries(file)).at(-1);
      if (!newest || isOver(newest)) return null;
      return this.write(await this.homeOf(file), file, { by, hash: newest.hash, size: newest.size });
    });
  }

  /** Newest first. What was at this path, and where the doc was before it moved here. */
  async versions(file: string): Promise<DocVersion[]> {
    return (await this.merged(file)).map(({ id, time, by, size, other }) => ({ id, time: new Date(time).toISOString(), by, what: other && FATES.has(by) ? `${WORDS[by]} ${other}` : WORDS[by], size })).reverse();
  }

  /** Null when there is no such version, or its text is gone or was changed. */
  async text(file: string, id: string): Promise<string | null> {
    const found = (await this.merged(file)).find((entry) => entry.id === id);
    const text = found ? await readPlain(this.textFile(found.home, found.hash)) : null;
    return text !== null && sha(text) === found?.hash ? text : null;
  }

  /** Waits for what runs in the background. */
  settled(): Promise<void> {
    return this.tidying;
  }

  /** Drops what is over the limits, and texts that nothing needs any more. */
  async tidy(home: string): Promise<void> {
    const docs = join(home, ...FOLDER, "docs");
    const names = await readdir(docs).catch(() => []);
    const all = new Map<string, Entry[]>();
    for (const name of names) all.set(join(docs, name), await this.read(join(docs, name)));
    const over = new Set(drop([...all.values()], Date.now()));
    const used = new Set<string>();
    for (const [folder, entries] of all) {
      for (const entry of entries) {
        if (over.has(entry)) await rm(join(folder, `${entry.id}.json`), { force: true });
        else used.add(entry.hash);
      }
    }
    const texts = join(home, ...FOLDER, "texts");
    for (const name of await readdir(texts).catch(() => [])) {
      if (used.has(name.replace(/\.md$/, ""))) continue;
      const info = await lstat(join(texts, name)).catch(() => null);
      if (info?.isFile() && Date.now() - info.mtimeMs > UNUSED_MS) await rm(join(texts, name), { force: true });
    }
  }

  private async trying(work: () => Promise<string | null>): Promise<string | null> {
    try {
      return await work();
    } catch (error: unknown) {
      if (this.problem === null) {
        this.problem = `Old versions of your docs cannot be kept in .galley/history. Saving still works. ${error instanceof Error ? error.message : String(error)}`;
        this.onProblem(this.problem);
      }
      return null;
    }
  }

  private async add(file: string, markdown: string, by: Entry["by"], other?: string, within?: string): Promise<string> {
    const home = within ?? (await this.homeOf(file));
    const hash = sha(markdown);
    await this.keepText(home, hash, markdown);
    const id = await this.write(home, file, { by, hash, size: markdown.length, ...(other === undefined ? {} : { other }) });
    // Another process may have been tidying up at this moment.
    await this.keepText(home, hash, markdown);
    return id;
  }

  private async write(home: string, file: string, entry: Omit<Entry, "id" | "time">): Promise<string> {
    const id = newId();
    const path = slashed(relative(home, file));
    const folder = await this.folder(home, "docs", folderFor(path));
    await writeWhole(join(folder, `${id}.json`), JSON.stringify({ path, ...entry }));
    if (entry.by === "edited") for (const { id: old } of thin(await this.read(folder), Date.now())) await rm(join(folder, `${old}.json`), { force: true });
    await this.tidyDaily(home);
    return id;
  }

  private async keepText(home: string, hash: string, markdown: string): Promise<void> {
    await this.folder(home, "texts");
    const file = this.textFile(home, hash);
    const now = new Date();
    const info = await lstat(file).catch(() => null);
    // The new time tells a process that is tidying up that this text is in use.
    if (info?.isFile() && info.size === Buffer.byteLength(markdown) && (await lutimes(file, now, now).then(() => true, () => false))) return;
    await writeWhole(file, markdown);
  }

  private textFile(home: string, hash: string): string {
    return join(home, ...FOLDER, "texts", `${hash}.md`);
  }

  /** Makes the folder one part at a time, and refuses a link, which could lead out of the docs folder. */
  private async folder(home: string, ...inside: string[]): Promise<string> {
    let path = home;
    for (const part of [...FOLDER, ...inside]) {
      path = join(path, part);
      await mkdir(path, { mode: 0o700 }).catch((error: unknown) => {
        if (!hasCode(error, "EEXIST")) throw error;
      });
      if (!(await isFolder(path))) throw new Error(`${path} is not a folder.`);
      if (part !== FOLDER[1]) continue;
      await writeFile(join(path, ".gitignore"), "*\n", { flag: "wx", mode: 0o600 }).catch((error: unknown) => {
        if (!hasCode(error, "EEXIST")) throw error;
      });
    }
    return path;
  }

  /** The nearest history at or above the doc, so the app and a command run in a folder inside use the same one. */
  private async homeOf(file: string): Promise<string> {
    return (await this.homes(file))[0] ?? this.base;
  }

  private async homes(file: string): Promise<string[]> {
    const found: string[] = [];
    for (let folder = dirname(file); ; folder = dirname(folder)) {
      if (await isHome(folder)) found.push(folder);
      if (folder === dirname(folder)) return found;
    }
  }

  /** Under this path only, oldest first. */
  private async entries(file: string): Promise<Kept[]> {
    const found = await Promise.all((await this.homes(file)).map(async (home) => (await this.read(join(home, ...FOLDER, "docs", folderFor(slashed(relative(home, file)))))).map((entry) => ({ ...entry, home }))));
    return found.flat().sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  private async read(folder: string): Promise<Entry[]> {
    if (!(await isFolder(folder))) return [];
    const ids = (await readdir(folder)).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -".json".length)).filter((id) => ID.test(id));
    const before = this.known.get(folder);
    const now = new Map<string, Entry | null>();
    for (const id of ids.sort()) now.set(id, before?.get(id) ?? parseEntry(id, await readPlain(join(folder, `${id}.json`))));
    this.known.set(folder, now);
    return [...now.values()].filter((entry) => entry !== null);
  }

  private async merged(file: string): Promise<Kept[]> {
    const found = new Map<string, Kept>();
    const visited = new Map<string, number>();
    const waiting: [file: string, before: number][] = [[file, Infinity]];
    for (let next = waiting.pop(); next; next = waiting.pop()) {
      const [path, before] = next;
      if ((visited.get(path) ?? -1) >= before) continue;
      visited.set(path, before);
      for (const entry of await this.entries(path)) {
        if (entry.time >= before) continue;
        found.set(entry.id, entry);
        if (entry.by === "moved" && entry.other) waiting.push([join(entry.home, ...entry.other.split("/")), entry.time]);
      }
    }
    return joinSame([...found.values()].sort((a, b) => (a.id < b.id ? -1 : 1)));
  }

  private async tidyDaily(home: string): Promise<void> {
    if (Date.now() - (this.tidied.get(home) ?? 0) < TIDY_EVERY_MS) return;
    this.tidied.set(home, Date.now());
    const marker = join(home, ...FOLDER, "tidied");
    const info = await lstat(marker).catch(() => null);
    if (info && Date.now() - info.mtimeMs < TIDY_EVERY_MS) return;
    await writeWhole(marker, "");
    if (info) this.tidying = this.tidying.then(() => this.trying(async () => (await this.tidy(home), null))).then(() => undefined);
  }
}

/** The watcher and the one who wrote can both report a change. The one who wrote knows more. */
function joinSame(entries: Kept[]): Kept[] {
  const joined: Kept[] = [];
  for (const entry of entries) {
    const before = joined.at(-1);
    if (!before || before.hash !== entry.hash || FATES.has(entry.by) || isOver(before)) joined.push(entry);
    else if ((before.by === "disk" || before.by === "found") && entry.by !== "disk" && entry.by !== "found" && entry.time - before.time < SAME_MS) joined[joined.length - 1] = { ...before, by: entry.by };
  }
  return joined;
}
