import { basename, dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { localId } from "../core/local-link.js";
import { DocStore, isDocPath } from "../server/store.js";
import { UsageError } from "./usage.js";

export interface Location {
  root: string;
  path: string;
}

/** Accept exactly the local IDs Galley gives out. URL normalization must never widen a selected folder. */
export function localPath(input: string): string {
  if (!input.startsWith("file:")) return input;
  try {
    const path = fileURLToPath(input);
    if (!path.includes("\0") && !input.startsWith("file:////") && localId(path, input.endsWith("/")) === input) return path;
  } catch (error: unknown) {
    if (!(error instanceof TypeError || error instanceof URIError)) throw error;
  }
  throw new UsageError("Copy the local ID from Galley again.");
}

/** Every command opens a folder like this, so the text of each doc it reads is in the history, also while no app is open. */
export function openDocs(folder: string): Promise<DocStore> {
  return DocStore.open(folder, { notesReads: true });
}

/** The current folder counts as the docs folder when the file is in it, so links like `../other.md` resolve. */
export function locate(file: string, cwd: string): Location {
  const absolute = resolve(cwd, file);
  const path = relative(cwd, absolute).split(sep).join("/");
  return isDocPath(path) ? { root: cwd, path } : { root: dirname(absolute), path: basename(absolute) };
}

/** The same for a file that is not a doc, such as a drawing. */
export function locateFile(file: string, cwd: string): Location {
  const absolute = resolve(cwd, file);
  const path = relative(cwd, absolute).split(sep).join("/");
  return path.split("/").some((part) => part === "" || part.startsWith(".")) || resolve(cwd, path) !== absolute ? { root: dirname(absolute), path: basename(absolute) } : { root: cwd, path };
}

export function count(amount: number, one: string, many: string): string {
  return `${amount} ${amount === 1 ? one : many}`;
}
