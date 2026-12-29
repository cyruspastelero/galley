import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, link, lstat, mkdir, open, readdir, realpath, rename, rm, stat, unlink, writeFile, type FileHandle } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, sep } from "node:path";
import { buildDoc, summarize } from "../core/document.js";
import { hashText } from "../core/parse.js";
import type { Doc, DocSummary, SearchResult } from "../core/types.js";

export type StoreErrorCode = "invalid" | "missing" | "exists" | "conflict" | "unreadable";

export class StoreError extends Error {
  constructor(
    readonly code: StoreErrorCode,
    message: string,
    readonly current?: Doc,
  ) {
    super(message);
    this.name = "StoreError";
  }
}

/** Written for agents, not readers, so they stay out of the library. */
const AGENT_FILES = new Set(["agents.md", "claude.md", "gemini.md"]);
const MAX_MATCHES_PER_DOC = 5;
const MAX_RESULTS = 50;
export const ICON_FOLDER = "assets/icons";
const MAX_ICONS = 500;
/** More than an icon may have, so a file that is cut off here is still refused for its size. */
const MAX_ICON_BYTES = 32 * 1024;

/** Disks that ignore case also treat lookalikes such as "ſ" and "s" as one letter. */
export function foldCase(path: string): string {
  return path.normalize("NFKC").toUpperCase().toLowerCase();
}

export function isDocPath(path: string): boolean {
  const parts = path.split("/");
  const name = foldCase(parts.at(-1) ?? "");
  return name.endsWith(".md") && !AGENT_FILES.has(name) && !parts.some((part) => part.startsWith(".") || part === "node_modules");
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

/** Null when a file or folder is missing, is not ours to read, or leads outside. Any other error is a bug. */
function readable<T>(reading: Promise<T>): Promise<T | null> {
  return reading.catch((error: unknown) => {
    if (error instanceof StoreError || (error instanceof Error && "syscall" in error)) return null;
    throw error;
  });
}

/** At most `limit` bytes from the start, however large the file says it is or grows to be. */
async function readStart(handle: FileHandle, limit: number): Promise<Buffer<ArrayBuffer>> {
  const buffer = Buffer.alloc(limit);
  let length = 0;
  while (length < limit) {
    const { bytesRead } = await handle.read(buffer, length, limit - length, length);
    if (!bytesRead) break;
    length += bytesRead;
  }
  return buffer.subarray(0, length);
}

async function isSameFile(a: string, b: string): Promise<boolean> {
  const [first, second] = await Promise.all([a, b].map((file) => lstat(file).catch(() => null)));
  return !!first && !!second && first.ino === second.ino && first.dev === second.dev;
}

export class DocStore {
  /** Writes run one at a time, so a save cannot slip between another save's check and its write. */
  private constructor(
    readonly root: string,
    private readonly queue: { last: Promise<unknown> } = { last: Promise.resolve() },
  ) {}

  static async open(folder: string): Promise<DocStore> {
    return new DocStore(await realpath(folder));
  }

  /** A store for one folder in this one. Both take turns writing. The folder must be a real one, not a link to another place. */
  async within(folder: string): Promise<DocStore> {
    const root = join(this.root, folder);
    const real = await realpath(root).catch((error: unknown) => {
      if (hasCode(error, "ENOENT")) throw new StoreError("missing", `The folder "${folder}" is missing.`);
      throw error;
    });
    if (real !== root || !(await stat(real)).isDirectory()) throw new StoreError("invalid", `"${folder}" is not a folder in ${this.root}.`);
    return new DocStore(root, this.queue);
  }

  async list(): Promise<DocSummary[]> {
    return (await this.listHashed()).map(({ hash: _, ...summary }) => summary);
  }

  /** With the hash of each text. Empty for one that cannot be read. */
  async listHashed(): Promise<(DocSummary & { hash: string })[]> {
    const paths = await this.walk("");
    const docs = await Promise.all(paths.map((path) => this.summary(path)));
    return docs.filter((doc) => doc !== null).sort((a, b) => a.path.localeCompare(b.path));
  }

  async read(path: string): Promise<Doc> {
    const file = await this.resolveDoc(path);
    const { markdown, modifiedAt } = await this.load(file, path);
    const doc = buildDoc(path, markdown, modifiedAt);
    const missing = await Promise.all(
      doc.assets.map(async (asset) => {
        if (asset.kind !== "image") return null;
        const found = await this.resolveFile(decodeURIComponent(asset.src.slice("/files/".length))).then(() => true, () => false);
        return found ? null : { level: "warning" as const, message: `The picture "${asset.label}" is missing from this folder.`, line: 1 };
      }),
    );
    return { ...doc, notes: [...doc.notes, ...missing.filter((note) => note !== null)] };
  }

  create(path: string, markdown: string): Promise<Doc> {
    return this.exclusive(async () => {
      const file = await this.resolveDoc(path);
      await mkdir(dirname(file), { recursive: true });
      try {
        await writeFile(file, markdown, { flag: "wx" });
      } catch (error: unknown) {
        if (hasCode(error, "EEXIST")) throw new StoreError("exists", `"${path}" already exists. Choose another name.`);
        throw error;
      }
      return this.read(path);
    });
  }

  /** For pictures that belong to a doc. A file already there is kept. */
  addFile(path: string, content: Uint8Array): Promise<void> {
    return this.exclusive(async () => {
      const file = await this.resolve(path);
      await this.assertInside(file);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content, { flag: "wx" }).catch((error: unknown) => {
        if (!hasCode(error, "EEXIST")) throw error;
      });
    });
  }

  save(path: string, markdown: string, baseHash: string): Promise<Doc> {
    return this.exclusive(async () => {
      const file = await this.resolveDoc(path);
      await this.assertUnchanged(file, path, baseHash);
      // Write beside the file, then swap, so a crash cannot leave half a document.
      const target = await this.realInside(file, path);
      const temporary = join(dirname(target), `.galley-${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, markdown, { mode: (await stat(target)).mode });
        // Agents do not wait for Galley. Checking again right before the swap leaves only an instant to collide in.
        await this.assertUnchanged(file, path, baseHash);
        await rename(temporary, target);
      } catch (error: unknown) {
        await rm(temporary, { force: true });
        throw error;
      }
      return this.read(path);
    });
  }

  rename(from: string, to: string): Promise<Doc> {
    return this.exclusive(async () => {
      const source = await this.resolveDoc(from);
      const target = await this.resolveDoc(to);
      await this.load(source, from);
      await mkdir(dirname(target), { recursive: true });
      await this.moveFile(source, target, to);
      return this.read(to);
    });
  }

  /** With `baseHash`, only when the text is still that one. */
  trash(path: string, baseHash?: string): Promise<string> {
    return this.exclusive(async () => {
      const source = await this.resolveDoc(path);
      await this.realInside(source, path);
      if (baseHash !== undefined) await this.assertUnchanged(source, path, baseHash);
      const { target, trashedTo } = await this.placeInTrash(path);
      await this.moveFile(source, target, path);
      return trashedTo;
    });
  }

  /** Keeps the text as it is now, before something else replaces it. */
  copyToTrash(path: string): Promise<string> {
    return this.exclusive(async () => {
      const { bytes } = await this.readInside(await this.resolveDoc(path), path);
      const { target, trashedTo } = await this.placeInTrash(path);
      await writeFile(target, bytes, { flag: "wx" });
      return trashedTo;
    });
  }

  /**
   * Where a doc or folder really is, by the same rules as reading it, with links and the case of folder names followed. For
   * deciding what may be done with it. It does not have to be there yet.
   */
  async locate(path: string): Promise<string> {
    const file = path.toLowerCase().endsWith(".md") ? await this.resolveDoc(path) : await this.resolve(path);
    const parent = dirname(file);
    let existing = parent;
    while (!(await lstat(existing).then(() => true, () => false))) existing = dirname(existing);
    return join(await realpath(existing), relative(existing, parent), basename(file));
  }

  /** True when nothing has this name, not even something that cannot be shown. Only then was a doc really deleted. */
  async isGone(path: string): Promise<boolean> {
    try {
      await lstat(join(this.root, ...path.split("/")));
      return false;
    } catch (error: unknown) {
      if (hasCode(error, "ENOENT") || hasCode(error, "ENOTDIR")) return true;
      throw error;
    }
  }

  /** True when both names lead to one file, as on disks that ignore letter case. */
  async isSame(a: string, b: string): Promise<boolean> {
    return isSameFile(join(this.root, ...a.split("/")), join(this.root, ...b.split("/")));
  }

  /** True for a file that is only a link to another one. */
  async isLink(path: string): Promise<boolean> {
    return (await lstat(await this.resolveDoc(path))).isSymbolicLink();
  }

  private async placeInTrash(path: string): Promise<{ target: string; trashedTo: string }> {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const trashedTo = `.galley/trash/${stamp}/${path}`;
    const target = join(this.root, trashedTo);
    this.assertReal(await this.realParent(target));
    await mkdir(dirname(target), { recursive: true });
    return { target, trashedTo };
  }

  async search(query: string): Promise<SearchResult[]> {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const results = await Promise.all((await this.list()).map((doc) => this.searchDoc(doc, needle)));
    return results
      .filter((result) => result !== null)
      .sort((a, b) => Number(b.title.toLowerCase().includes(needle)) - Number(a.title.toLowerCase().includes(needle)))
      .slice(0, MAX_RESULTS);
  }

  /** Contents of a picture or other file in the folder. */
  async readFile(path: string): Promise<Buffer<ArrayBuffer>> {
    return (await this.readInside(await this.resolve(path), path)).bytes;
  }

  /** The start of an icon file: enough to draw any icon, or to see that it is too large to be one. */
  async readIcon(path: string): Promise<string> {
    return (await this.readInside(await this.resolve(path), path, MAX_ICON_BYTES)).bytes.toString("utf8");
  }

  /**
   * The reader's own icons for the diagrams in a doc: those in `assets/icons` beside it and in each folder above it, up
   * to this one. The nearest wins. One that cannot be read, or that leads out of the folder, is left out.
   */
  async iconFiles(doc = ""): Promise<{ name: string; source: string }[]> {
    const parents = doc.split("/").slice(0, -1);
    const found = new Map<string, string>();
    for (let depth = parents.length; depth >= 0; depth -= 1) {
      const folder = [...parents.slice(0, depth), ICON_FOLDER].join("/");
      const entries = (await readable(this.resolve(folder).then((path) => readdir(path)))) ?? [];
      const names = entries.filter((entry) => entry.endsWith(".svg") && !entry.startsWith(".")).map((entry) => entry.slice(0, -".svg".length));
      // One at a time, so a folder full of large files never sits in memory at once.
      for (const name of names.sort()) {
        if (found.size >= MAX_ICONS) break;
        if (found.has(name)) continue;
        const source = await readable(this.readIcon(`${folder}/${name}.svg`));
        if (source !== null) found.set(name, source);
      }
    }
    return [...found].map(([name, source]) => ({ name, source })).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Absolute path of an existing file in the folder. */
  async resolveFile(path: string): Promise<string> {
    const file = await this.realInside(await this.resolve(path), path);
    if ((await stat(file)).isFile()) return file;
    throw new StoreError("missing", `"${path}" was not found.`);
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.last.then(work).catch((error: unknown) => {
      if (hasCode(error, "ENAMETOOLONG")) throw new StoreError("invalid", "This computer cannot save it: its name and the folders it is in are too long together.");
      if (hasCode(error, "EACCES") || hasCode(error, "EPERM")) throw new StoreError("invalid", "This computer does not let Galley write there.");
      throw error;
    });
    this.queue.last = result.catch(() => undefined); // The caller gets the error; the queue only needs to move on.
    return result;
  }

  private async walk(folder: string): Promise<string[]> {
    const entries = await readdir(join(this.root, folder), { withFileTypes: true });
    const found = await Promise.all(
      entries.map(async (entry) => {
        const path = folder ? `${folder}/${entry.name}` : entry.name;
        if (entry.name.startsWith(".") || entry.name === "node_modules") return [];
        if (entry.isDirectory()) return this.walk(path);
        return (entry.isFile() || entry.isSymbolicLink()) && isDocPath(path) ? [path] : [];
      }),
    );
    return found.flat();
  }

  /** Null when the file vanished or points outside the folder: neither belongs in the list. */
  private async summary(path: string): Promise<(DocSummary & { hash: string }) | null> {
    try {
      const { markdown, modifiedAt } = await this.load(await this.resolveDoc(path), path);
      return { ...summarize(path, markdown, modifiedAt), hash: hashText(markdown) };
    } catch (error: unknown) {
      if (!(error instanceof StoreError)) throw error;
      if (error.code !== "unreadable") return null;
      const name = path.split("/").pop() ?? path;
      return { path, title: name.replace(/\.md$/i, ""), modifiedAt: new Date(0).toISOString(), status: null, hash: "" };
    }
  }

  private async searchDoc(doc: DocSummary, needle: string): Promise<SearchResult | null> {
    const loaded = await this.resolveDoc(doc.path).then((file) => this.load(file, doc.path)).catch((error: unknown) => {
      if (error instanceof StoreError) return { markdown: "" }; // Removed or unreadable since it was listed.
      throw error;
    });
    const matches = loaded.markdown
      .split("\n")
      .map((text, index) => ({ line: index + 1, text: text.trim().slice(0, 200) }))
      .filter(({ text }) => text.toLowerCase().includes(needle))
      .slice(0, MAX_MATCHES_PER_DOC);
    const inName = `${doc.title} ${doc.path}`.toLowerCase().includes(needle);
    return matches.length || inName ? { path: doc.path, title: doc.title, matches } : null;
  }

  private async load(file: string, path: string): Promise<{ markdown: string; modifiedAt: string }> {
    const { bytes, modifiedAt } = await this.readInside(file, path);
    try {
      return { markdown: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), modifiedAt };
    } catch {
      throw new StoreError("unreadable", `"${path}" is not saved as UTF-8 text. Convert it to UTF-8, then open it again.`);
    }
  }

  private async readInside(file: string, path: string, limit?: number): Promise<{ bytes: Buffer<ArrayBuffer>; modifiedAt: string }> {
    const real = await this.realInside(file, path);
    try {
      // The path was just checked. Refusing links here stops it being swapped for one that leads outside.
      // Opening a pipe would otherwise wait for somebody to write to it.
      const handle = await open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      try {
        const info = await handle.stat();
        if (!info.isFile()) throw new StoreError("missing", `"${path}" was not found.`);
        return { modifiedAt: info.mtime.toISOString(), bytes: limit === undefined ? await handle.readFile() : await readStart(handle, limit) };
      } finally {
        await handle.close();
      }
    } catch (error: unknown) {
      if (["ENOENT", "ENOTDIR", "EISDIR", "ELOOP"].some((code) => hasCode(error, code))) {
        throw new StoreError("missing", `"${path}" was not found.`);
      }
      throw error;
    }
  }

  private async assertUnchanged(file: string, path: string, baseHash: string): Promise<void> {
    if (hashText((await this.load(file, path)).markdown) !== baseHash) {
      throw new StoreError("conflict", "This file changed on disk after you opened it.", await this.read(path));
    }
  }

  /** Never replaces an existing file, and an agent still writing to the old name loses nothing. */
  private async moveFile(source: string, target: string, label: string): Promise<void> {
    if (await isSameFile(source, target)) return rename(source, target); // Only the letter case changes.
    if ((await lstat(source)).isSymbolicLink()) {
      const isTaken = await lstat(target).then(() => true, () => false);
      if (isTaken) throw new StoreError("exists", `"${label}" already exists. Choose another name.`);
      return rename(source, target);
    }
    try {
      await link(source, target);
    } catch (error: unknown) {
      if (hasCode(error, "EEXIST")) throw new StoreError("exists", `"${label}" already exists. Choose another name.`);
      if (!["EPERM", "ENOTSUP", "ENOSYS", "EXDEV"].some((code) => hasCode(error, code))) throw error;
      await copyFile(source, target, constants.COPYFILE_EXCL); // This disk has no hard links.
    }
    await unlink(source);
  }

  private resolveDoc(path: string): Promise<string> {
    if (!isDocPath(path)) throw new StoreError("invalid", `"${path}" is not a document name. Use a name that ends in .md.`);
    return this.resolve(path);
  }

  private async resolve(path: string): Promise<string> {
    const parts = path.split("/");
    const isPlain = parts.every((part) => part !== "" && !part.startsWith(".") && !part.includes("\0") && (sep === "/" || !part.includes(sep)));
    if (!path || isAbsolute(path) || !isPlain) throw new StoreError("invalid", `"${path}" is not a path inside this folder.`);
    const file = join(this.root, ...parts);
    await this.assertInside(file);
    return file;
  }

  /** Follows symlinks on the nearest part of the path that exists, and refuses anything that leads outside. */
  private async assertInside(file: string): Promise<void> {
    const real = await this.realParent(file);
    this.assertReal(real);
    this.assertVisible(real);
  }

  private async realParent(file: string): Promise<string | null> {
    let existing = file;
    while (!(await lstat(existing).then(() => true, () => false))) existing = dirname(existing);
    return realpath(existing).catch(() => null);
  }

  private async realInside(file: string, path: string): Promise<string> {
    try {
      const real = await realpath(file);
      this.assertReal(real);
      this.assertVisible(real);
      // "chart.png" that leads to "keys.json" would be uploaded as a picture nobody looked at.
      if (extname(real).toLowerCase() !== extname(path).toLowerCase()) throw new StoreError("invalid", `"${path}" leads to another kind of file.`);
      return real;
    } catch (error: unknown) {
      if (hasCode(error, "ENOENT") || hasCode(error, "ENOTDIR")) throw new StoreError("missing", `"${path}" was not found.`);
      throw error;
    }
  }

  /** A link with an ordinary name must not reach what the folder hides, such as ".env". */
  private assertVisible(real: string | null): void {
    const parts = relative(this.root, real ?? this.root).split(sep);
    if (parts.some((part) => part.startsWith(".") || part === "node_modules")) {
      throw new StoreError("invalid", "That path leads to a hidden file.");
    }
  }

  private assertReal(real: string | null): void {
    const fromRoot = real === null ? ".." : relative(this.root, real);
    if (fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
      throw new StoreError("invalid", "That path leads outside this folder.");
    }
  }
}
