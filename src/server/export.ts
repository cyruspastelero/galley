import { createWriteStream } from "node:fs";
import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, posix, relative, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { isWithin, mirrorAbove } from "../confluence/mirrors.js";
import { withoutKept } from "../core/kept.js";
import { linkedFiles } from "../core/linked-files.js";
import { PICTURE_TYPES } from "./files.js";
import { type DocStore, isDocPath, StoreError } from "./store.js";
import { zip, type ZipFile } from "./zip.js";

export interface Export {
  /** For the ZIP file or the new folder. */
  name: string;
  docs: number;
  /** Pictures and other files the docs show or link to. */
  files: number;
  /** Files that docs name but that are not there, or are not pictures and outside the folder. */
  leftOut: string[];
  contents: () => AsyncGenerator<ZipFile>;
}

/** Windows takes a backslash or a drive letter for another place, so a ZIP file with one could write anywhere there. */
const isUnsafeName = (path: string): boolean => /[\\\p{Cc}]|(^|\/)[a-z]:/iu.test(path);

/**
 * The docs in a folder, the page above them, and the files they use. Everything keeps its place, so relative links work.
 * `folder` is empty for all docs.
 */
export async function exportFolder(store: DocStore, folder: string): Promise<Export> {
  if (folder.split("/").some((part) => part.startsWith("."))) throw new StoreError("invalid", "Choose a folder with docs in it.");
  // A doc beside the copy of a space only shares its name.
  const isSpace = folder !== "" && (await mirrorAbove(join(store.root, folder)))?.folder === join(store.root, folder);
  const docs = (await store.list()).map(({ path }) => path).filter((path) => !folder || path.startsWith(`${folder}/`) || (!isSpace && path === `${folder}.md`));
  if (!docs.length) throw new StoreError("missing", "There are no docs in this folder to export.");
  const unsafe = docs.find(isUnsafeName);
  if (unsafe) throw new StoreError("invalid", `Rename "${unsafe}" first. Other computers cannot save a file with that name.`);
  // The reader chose this folder. A link must not bring along a private file from elsewhere in the docs.
  const mayShare = (file: string): boolean => !isUnsafeName(file) && (!folder || file.startsWith(`${folder}/`) || extname(file).toLowerCase() in PICTURE_TYPES);
  const files = new Set<string>();
  const leftOut: string[] = [];
  for (const path of docs) {
    for (const file of linkedFiles(await textOf(store, path), path)) {
      if (isDocPath(file) || files.has(file) || leftOut.includes(file)) continue;
      const isFile = mayShare(file) && await store.resolveFile(file).then((real) => mayShare(relative(store.root, real).split(sep).join("/")), (error: unknown) => {
        if (error instanceof StoreError) return false; // Not there, a folder, or outside the docs.
        throw error;
      });
      if (isFile) files.add(file);
      else leftOut.push(file);
    }
  }
  const paths = [...docs, ...files];
  const top = commonFolder(paths);
  async function* contents(): AsyncGenerator<ZipFile> {
    for (const path of paths) {
      const content = await store.readFile(path);
      yield { path: path.slice(top.length), content: files.has(path) ? content : readyToShare(content) };
    }
  }
  return { name: basename(folder || store.root), docs: docs.length, files: files.size, leftOut, contents };
}

const textOf = async (store: DocStore, path: string): Promise<string> => (await store.readFile(path)).toString("utf8");

/** Placeholders for parts of a Confluence page mean nothing outside Galley. All other text stays exactly as it is. */
function readyToShare(content: Buffer): Uint8Array {
  const { markdown, count } = withoutKept(content.toString("utf8"));
  return count ? Buffer.from(markdown, "utf8") : content;
}

/** The deepest folder that holds all of them, with a slash at the end. */
function commonFolder(paths: readonly string[]): string {
  let top = `${posix.dirname(paths[0]!)}/`;
  while (top !== "./" && !paths.every((path) => path.startsWith(top))) top = `${posix.dirname(top)}/`;
  return top === "./" ? "" : top;
}

export async function writeZip(target: string, contents: AsyncIterable<ZipFile>): Promise<void> {
  // "wx" fails before anything is written, so an older file there is never touched or removed.
  const stream = createWriteStream(target, { flags: "wx" });
  let isOurs = false;
  stream.once("open", () => (isOurs = true));
  try {
    await pipeline(zip(contents), stream);
  } catch (error: unknown) {
    if (isOurs) await rm(target, { force: true });
    throw taken(error, target);
  }
}

/** Makes the folder. One that is there already is left alone. */
export async function writeFolder(store: DocStore, target: string, contents: AsyncIterable<ZipFile>): Promise<void> {
  const above = await realpath(dirname(target));
  // Inside the docs, every copy would become a doc of its own.
  if (above === store.root || isWithin(above, store.root)) throw new StoreError("invalid", "Choose a place outside your docs folder, or export a ZIP file.");
  await mkdir(target).catch((error: unknown) => {
    throw taken(error, target);
  });
  try {
    for await (const { path, content } of contents) {
      const file = join(target, ...path.split("/"));
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content, { flag: "wx" });
    }
  } catch (error: unknown) {
    await rm(target, { recursive: true, force: true });
    throw error;
  }
}

/** Like a browser download: a name that is taken gets a number. */
export async function saveToFolder(store: DocStore, parent: string, { name, contents }: Export): Promise<string> {
  for (let count = 1; ; count += 1) {
    const target = join(parent, count === 1 ? name : `${name} ${count}`);
    try {
      await writeFolder(store, target, contents());
      return target;
    } catch (error: unknown) {
      if (!(error instanceof StoreError) || error.code !== "exists") throw error;
    }
  }
}

function taken(error: unknown, target: string): unknown {
  return error instanceof Error && "code" in error && error.code === "EEXIST" ? new StoreError("exists", `"${basename(target)}" already exists. Choose another name.`) : error;
}
