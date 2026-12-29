import { basename, dirname, relative, resolve, sep } from "node:path";
import { isDocPath } from "../server/store.js";

export interface Location {
  root: string;
  path: string;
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
