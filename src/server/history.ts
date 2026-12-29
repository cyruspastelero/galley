import { createHash, randomBytes } from "node:crypto";
import { lstat, lutimes } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import type { DocVersion, Fate, Writer } from "../core/types.js";
import { DOC_FOLDER, isPrivate, isReallyIn, makeFolder, namesIn, readFrom, realFolder, remove, TEMPORARY_FILE, TEXT_FILE, VERSION_FILE, writeWhole } from "./history-files.js";
import { foldCase, isDocPath, isSameFile } from "./store.js";
import { drop, type Entry, thin } from "./history-limits.js";

const TIDY_EVERY_MS = 24 * 60 * 60_000;
/** Within this time, a change seen on disk and one that says who made it are the same change. */
const SAME_MS = 10_000;
const TIME_LENGTH = 9;
const ID = /^[0-9a-z]{13}$/;
const HASH = /^[0-9a-f]{64}$/;
/** Clocks differ a little. A version from later than this would hide everything that is written now. */
const AHEAD_MS = 60 * 60_000;

const WORDS: Record<Writer | Fate, string> = {
  found: "First seen by Galley",
  disk: "Changed on disk",
  edited: "Edited in Galley",
  galley: "Written by Galley",
  synced: "Synced from Confluence",
  restored: "Restored",
  moved: "Moved here",
  left: "Moved away",
  trashed: "Moved to the trash",
  deleted: "Deleted on disk",
};
const FATES: ReadonlySet<string> = new Set<Fate>(["moved", "left", "trashed", "deleted"]);
const isOver = ({ by }: Entry): boolean => by !== "moved" && FATES.has(by);

interface Stored extends Entry {
  path: string;
}

interface Kept extends Stored {
  /** The folder whose history holds it. */
  home: string;
}

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const slashed = (path: string): string => path.split(sep).join("/");
/** Disks that ignore case know a doc by several names. */
const folderFor = (path: string): string => sha(foldCase(path)).slice(0, 32);

/** The folded folder is an index. Only the disk can tell if another spelling names the same file. */
function belongsTo(home: string, file: string) {
  const path = slashed(relative(home, file));
  const aliases = new Map<string, boolean>();
  return async (other: string): Promise<boolean> => {
    if (path === other) return true;
    const known = aliases.get(other);
    if (known !== undefined) return known;
    const candidate = join(home, ...other.split("/"));
    const same = foldCase(path) === foldCase(other) && await isReallyIn(home, candidate) && await isSameFile(file, candidate);
    aliases.set(other, same);
    return same;
  };
}

let last = 0;
/** Sorts by time, also for two versions in the same instant. */
function newId(): string {
  last = Math.max(last + 1, Date.now());
  return last.toString(36).padStart(TIME_LENGTH, "0") + (randomBytes(4).readUInt32BE() % 36 ** 4).toString(36).padStart(4, "0");
}

/**
 * A version as it is in its file, or null. The docs folder can come from somebody else, so nothing in it is taken as it is:
 * the time comes from the name of the file, and every other field must be what Galley could have written.
 */
function parseEntry(id: string, text: string | null): Stored | null {
  let data: unknown = null;
  try {
    data = JSON.parse(text ?? "null");
  } catch {
    return null; // Not something Galley wrote.
  }
  if (typeof data !== "object" || data === null) return null;
  const time = parseInt(id.slice(0, TIME_LENGTH), 36);
  const { path, by, hash, size, other, held } = data as Partial<Record<keyof Stored, unknown>>;
  if (typeof path !== "string" || !isDocPath(path) || path.includes("\0") || path.split("/").some((part) => !part || part.includes(sep))) return null;
  if (time > Date.now() + AHEAD_MS || typeof by !== "string" || !Object.hasOwn(WORDS, by)) return null;
  if (typeof hash !== "string" || !HASH.test(hash) || typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) return null;
  // Only a doc path from this folder down. Whether it also leads there is looked at before it is followed.
  const isPath = typeof other === "string" && isDocPath(other) && !/[\p{Cc}\\]/u.test(other) && other.split("/").every((part) => part !== "");
  return { id, time, path, by: by as Entry["by"], hash, size, ...(isPath ? { other } : {}), ...(held === true ? { held } : {}) };
}

const told = new Set<string>();
/** A command can open the same folder more than once. */
function tellOnce(message: string): void {
  if (!told.has(message)) process.stderr.write(`galley: ${message}\n`);
  told.add(message);
}

const byId = (a: Entry, b: Entry): number => (a.id < b.id ? -1 : 1);

/** Of the versions of one doc, oldest first. */
const idsIn = async (home: string, doc: string): Promise<string[]> => (await namesIn(VERSION_FILE, home, "docs", doc)).map((name) => name.slice(0, -".json".length));

const describe = ({ id, time, by, size, other }: Entry): DocVersion => {
  const what = other && by === "moved" ? `Moved here from ${other}` : other && by === "left" ? `Moved to ${other}` : WORDS[by];
  return { id, time: new Date(time).toISOString(), by, what, size };
};

/**
 * Every version of a doc that Galley saw, in `.galley/history`. Each text and each version is a file of its own that never
 * changes, so any number of processes can write at once without waiting for each other.
 *
 * It is a help, never a condition: what goes wrong here is told once, and the save goes on.
 */
export class History {
  /** Told once why old versions cannot be kept. */
  onProblem: (message: string) => void = tellOnce;
  problem: string | null = null;
  private readonly known = new Map<string, Map<string, Stored | null>>();
  /** The text that this process saw last, so a command that reads a doc three times looks here once. */
  private readonly lastSeen = new Map<string, string>();
  private readonly tidied = new Map<string, number>();
  private tidying: Promise<void> = Promise.resolve();

  /** `base` is the docs folder. It gets a history when there is none yet in the folders between a doc and the top. */
  constructor(private readonly base: string) {}

  /** The text of a doc as it is, before anything replaces it. The version that holds it, or null when it could not be kept. */
  seen(file: string, markdown: string): Promise<string | null> {
    return this.trying(async () => {
      const newest = await this.newest(file);
      if (!newest || isOver(newest) || newest.hash !== sha(markdown)) return this.add(file, markdown, newest ? "disk" : "found");
      await this.keepText(newest.home, newest.hash, markdown);
      return newest.id;
    });
  }

  /** The same for a command that only reads the doc. */
  async read(file: string, markdown: string): Promise<void> {
    const hash = sha(markdown);
    if (this.lastSeen.get(file) === hash) return;
    this.lastSeen.set(file, hash);
    await this.seen(file, markdown);
  }

  /** Keeps the newest version from being thinned, for an agent that is told about it. */
  async hold(file: string): Promise<void> {
    await this.trying(async () => {
      const newest = await this.newest(file);
      if (newest?.by !== "edited" || newest.held) return null;
      return this.write(newest.home, file, { by: newest.by, hash: newest.hash, size: newest.size, held: true });
    });
  }

  /** The text of a doc after Galley changed it. */
  note(file: string, markdown: string, by: Writer): Promise<string | null> {
    return this.trying(async () => {
      const newest = await this.newest(file);
      const isSame = newest && !isOver(newest) && newest.hash === sha(markdown);
      const isAnonymous = newest && (newest.by === "disk" || newest.by === "found") && Date.now() - newest.time < SAME_MS;
      return isSame && !isAnonymous ? newest.id : this.add(file, markdown, by);
    });
  }

  async moved(from: string, to: string, markdown: string): Promise<void> {
    await this.trying(async () => {
      let home = await this.homeOf(from);
      while (!to.startsWith(home + sep) && home !== dirname(home)) home = dirname(home);
      if (!(await this.homes(from)).includes(home)) home = this.base;
      const [source, target] = [from, to].map((file) => slashed(relative(home, file))) as [string, string];
      const id = await this.add(to, markdown, "moved", source, home);
      if (!(await belongsTo(home, to)(source))) await this.add(from, markdown, "left", target, home);
      return id;
    });
  }

  async ended(file: string, by: "trashed" | "deleted"): Promise<void> {
    await this.trying(async () => {
      const newest = await this.newest(file);
      if (!newest || isOver(newest)) return null;
      return this.write(await this.homeOf(file), file, { by, hash: newest.hash, size: newest.size });
    });
  }

  /** Newest first. What was at this path, and where the doc was before it moved here. */
  async versions(file: string): Promise<DocVersion[]> {
    return joinSame(await this.all(file)).map(describe).reverse();
  }

  /** One version, also one that the list shows together with another. */
  async find(file: string, id: string): Promise<DocVersion | null> {
    const found = await this.entry(file, id);
    return found ? describe(found) : null;
  }

  /** True when this is the text of that version. */
  async isText(file: string, id: string, markdown: string): Promise<boolean> {
    return (await this.entry(file, id))?.hash === sha(markdown);
  }

  /** Null when there is no such version, or its text is gone or was changed. */
  async text(file: string, id: string): Promise<string | null> {
    const found = await this.entry(file, id);
    const text = found ? await readFrom(`${found.hash}.md`, found.home, "texts") : null;
    return text !== null && sha(text) === found?.hash ? text : null;
  }

  /** An id comes from outside. It is only compared, never made part of a path, and has to look like one all the same. */
  private async entry(file: string, id: string): Promise<Kept | null> {
    return ID.test(id) ? ((await this.all(file)).find((entry) => entry.id === id) ?? null) : null;
  }

  /** Waits for what runs in the background. */
  settled(): Promise<void> {
    return this.tidying;
  }

  /** Drops what is over the limits, and texts that nothing needs any more. */
  async tidy(home: string): Promise<void> {
    const all = new Map<string, Stored[]>();
    const documents = new Map<string, Stored[]>();
    for (const doc of await namesIn(DOC_FOLDER, home, "docs")) {
      const entries = await this.entriesIn(home, doc);
      all.set(doc, entries);
      for (const entry of entries) {
        const versions = documents.get(entry.path) ?? [];
        versions.push(entry);
        documents.set(entry.path, versions);
      }
      for (const name of await namesIn(TEMPORARY_FILE, home, "docs", doc)) await remove(name, home, ["docs", doc], true);
    }
    const over = new Set(drop([...documents.values()], Date.now()));
    const used = new Set<string>();
    for (const [doc, entries] of all) {
      for (const entry of entries) {
        if (over.has(entry)) await remove(`${entry.id}.json`, home, ["docs", doc]);
        else used.add(`${entry.hash}.md`);
      }
    }
    for (const name of await namesIn(TEXT_FILE, home, "texts")) if (!used.has(name)) await remove(name, home, ["texts"], true);
    for (const name of await namesIn(TEMPORARY_FILE, home, "texts")) await remove(name, home, ["texts"], true);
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
    const doc = folderFor(path);
    const folder = await makeFolder(home, "docs", doc);
    await writeWhole(join(folder, `${id}.json`), JSON.stringify({ path, ...entry }));
    if (entry.by === "edited") {
      const versions = (await this.entriesIn(home, doc)).filter((one) => one.path === path);
      for (const { id: old } of thin(versions, Date.now())) await remove(`${old}.json`, home, ["docs", doc]);
    }
    await this.tidyDaily(home);
    return id;
  }

  private async keepText(home: string, hash: string, markdown: string): Promise<void> {
    const file = join(await makeFolder(home, "texts"), `${hash}.md`);
    const now = new Date();
    // The new time tells a process that is tidying up that this text is in use.
    if ((await readFrom(`${hash}.md`, home, "texts")) === markdown && (await lutimes(file, now, now).then(() => true, () => false))) return;
    await writeWhole(file, markdown);
  }

  /** The nearest one, so the app and a command run in a folder inside use the same. */
  private async homeOf(file: string): Promise<string> {
    return (await this.homes(file))[0] ?? this.base;
  }

  /**
   * Folders with a history, from the doc up to the folder that was opened. Above that only the reader's own, because in a
   * shared place such as /tmp somebody else could wait there for copies of the docs.
   */
  private async homes(file: string): Promise<string[]> {
    const found: string[] = [];
    for (let folder = dirname(file); ; folder = dirname(folder)) {
      if ((await realFolder(folder)) && (await this.mayUse(folder))) found.push(folder);
      if (folder === dirname(folder)) return found;
    }
  }

  private async mayUse(folder: string): Promise<boolean> {
    if (await isReallyIn(this.base, folder)) return true;
    const isAbove = this.base.startsWith(folder.endsWith(sep) ? folder : folder + sep);
    return isAbove && isPrivate(folder);
  }

  /** Under this path only, oldest first. */
  private async entries(file: string): Promise<Kept[]> {
    const found = await Promise.all((await this.homes(file)).map(async (home) => {
      const matches = belongsTo(home, file);
      const kept: Kept[] = [];
      for (const entry of await this.entriesIn(home, folderFor(slashed(relative(home, file))))) {
        if (await matches(entry.path)) kept.push({ ...entry, home });
      }
      return kept;
    }));
    return found.flat().sort(byId);
  }

  /** The last one of those, without reading the others. */
  private async newest(file: string): Promise<Kept | null> {
    let last: Kept | null = null;
    for (const home of await this.homes(file)) {
      const doc = folderFor(slashed(relative(home, file)));
      const matches = belongsTo(home, file);
      for (const id of (await idsIn(home, doc)).reverse()) {
        if (last && last.id > id) break;
        const entry = parseEntry(id, await readFrom(`${id}.json`, home, "docs", doc));
        if (!entry || !(await matches(entry.path))) continue;
        last = { ...entry, home };
        break;
      }
    }
    return last;
  }

  private async entriesIn(home: string, doc: string): Promise<Stored[]> {
    const folder = join(home, doc);
    const before = this.known.get(folder);
    const now = new Map<string, Stored | null>();
    for (const id of await idsIn(home, doc)) now.set(id, before?.get(id) ?? parseEntry(id, await readFrom(`${id}.json`, home, "docs", doc)));
    this.known.set(folder, now);
    return [...now.values()].filter((entry) => entry !== null);
  }

  private async all(file: string): Promise<Kept[]> {
    const found = new Map<string, Kept>();
    const visited = new Map<string, number>();
    const waiting: [file: string, before: number][] = [[file, Infinity]];
    for (let next = waiting.pop(); next; next = waiting.pop()) {
      const [path, before] = next;
      // Each step goes back in time, and no path is looked at twice for the same time or an earlier one, so a circle ends.
      if ((visited.get(path) ?? -1) >= before) continue;
      visited.set(path, before);
      for (const entry of await this.entries(path)) {
        if (entry.time >= before) continue;
        found.set(entry.id, entry);
        if (entry.by !== "moved" || !entry.other) continue;
        const source = join(entry.home, ...entry.other.split("/"));
        if (await isReallyIn(entry.home, source)) waiting.push([source, entry.time]);
      }
    }
    return [...found.values()].sort(byId);
  }

  private async tidyDaily(home: string): Promise<void> {
    if (Date.now() - (this.tidied.get(home) ?? 0) < TIDY_EVERY_MS) return;
    this.tidied.set(home, Date.now());
    const marker = join(await makeFolder(home), "tidied");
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
    else if (entry.held) joined[joined.length - 1] = { ...before, id: entry.id };
  }
  return joined;
}
