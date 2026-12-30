import { stat } from "node:fs/promises";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { mirrorAbove } from "../confluence/mirrors.js";
import { exportFolder, writeFolder, writeZip } from "../server/export.js";
import { count, localPath, type Location, openDocs } from "./locate.js";
import { print, printJson } from "./output.js";
import { UsageError } from "./usage.js";

/** The current folder counts as the docs folder when it holds this one, so pictures beside the folder come along. */
async function locateFolder(folder: string): Promise<Location> {
  const absolute = resolve(folder);
  if (!(await stat(absolute)).isDirectory()) throw new UsageError("Choose a folder to export.");
  const inside = (root: string): string => relative(root, absolute).split(sep).join("/");
  const mirror = await mirrorAbove(absolute);
  if (mirror) return { root: mirror.root, path: inside(mirror.root) };
  const path = inside(process.cwd());
  if (path !== "" && path.split("/").some((part) => part === "" || part.startsWith("."))) return { root: dirname(absolute), path: basename(absolute) };
  return resolve(process.cwd(), path) === absolute ? { root: process.cwd(), path } : { root: dirname(absolute), path: basename(absolute) };
}

export async function exportDocs(folder: string, out: string | undefined, isJson: boolean): Promise<void> {
  const { root, path } = await locateFolder(localPath(folder));
  const store = await openDocs(root);
  const { name, docs, files, leftOut, contents } = await exportFolder(store, path);
  const target = resolve(out ?? `${name}.zip`);
  if (target.toLowerCase().endsWith(".zip")) await writeZip(target, contents());
  else await writeFolder(store, target, contents());
  if (isJson) return printJson({ path: target, docs, files, leftOut });
  print(`Exported ${count(docs, "doc", "docs")} and ${count(files, "other file", "other files")} to ${target}`);
  for (const file of leftOut) print(`Left out, because it is missing or outside this folder: ${file}`);
}
