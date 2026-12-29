import type { DocVersion } from "../core/types.js";
import { hashText } from "../core/parse.js";
import { DocStore, StoreError } from "../server/store.js";
import { locate } from "./locate.js";
import { print, printable, printJson } from "./output.js";
import { UsageError } from "./usage.js";

interface HistoryFlags {
  show: string | undefined;
  restore: string | undefined;
  isJson: boolean;
}

const forJson = ({ id, ...version }: DocVersion): object => ({ version: id, ...version });

/** Lists the versions of a doc, prints one, or puts one back. Only the last one changes the doc. */
export async function history(file: string, { show, restore, isJson }: HistoryFlags): Promise<void> {
  if (show !== undefined && restore !== undefined) throw new UsageError("Use --show or --restore, not both.");
  const { root, path } = locate(file, process.cwd());
  const store = await DocStore.open(root);
  // So that the text of this moment is in the list too. A doc that has no history yet gets none by only looking.
  if ((await store.versions(path)).length) await store.noteDisk(path);
  if (show !== undefined) return printVersion(store, path, show, isJson);
  if (restore !== undefined) return putBack(store, file, path, restore, isJson);
  const versions = await store.versions(path);
  if (versions.length === 0 && (await store.isGone(path))) throw new StoreError("missing", `"${path}" was not found, and Galley has no versions of it.`);
  if (isJson) return printJson({ file: path, versions: versions.map(forJson) });
  if (versions.length === 0) return print(`Galley has no versions of ${file} yet. It keeps them while the app is open, and whenever a galley command changes a doc.`);
  for (const { id, time, what, size } of versions) print(`${id}  ${localTime(time)}  ${`${size.toLocaleString("en-US")} characters`.padStart(18)}  ${what}`);
  print(`\nRead one: galley history ${JSON.stringify(file)} --show <version>`);
}

async function printVersion(store: DocStore, path: string, id: string, isJson: boolean): Promise<void> {
  const { version, markdown } = await store.version(path, id);
  if (isJson) return printJson({ file: path, ...forJson(version), markdown });
  // A file gets the exact text. A screen gets it without what could rewrite the screen.
  process.stdout.write(process.stdout.isTTY ? printable(markdown) : markdown);
}

async function putBack(store: DocStore, file: string, path: string, id: string, isJson: boolean): Promise<void> {
  const current = (await store.isGone(path)) ? null : hashText((await store.read(path)).markdown);
  const { replaced } = await store.restore(path, id, current);
  if (isJson) return printJson({ file: path, restored: id, replaced });
  print(`Restored ${file}.`);
  if (replaced) print(`The text that was there is version ${replaced}. If somebody else wrote it, bring both together: galley history ${JSON.stringify(file)} --show ${replaced}`);
}

function localTime(time: string): string {
  const date = new Date(time);
  const two = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
}
