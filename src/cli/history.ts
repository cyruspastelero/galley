import { type Difference, difference, missingFrom, type Part, partsOf } from "../core/since.js";
import type { DocVersion } from "../core/types.js";
import { type DocStore, StoreError } from "../server/store.js";
import { quote } from "./confluence.js";
import { locate, openDocs } from "./locate.js";
import { print, printable, printJson } from "./output.js";
import { UsageError } from "./usage.js";

interface HistoryFlags {
  show: string | undefined;
  since: string | undefined;
  restore: string | undefined;
  from: string | undefined;
  isJson: boolean;
}

/** `text` is what a version had that the doc no longer has. */
interface Gone extends Part {
  version: string;
}
interface Step extends Difference {
  version: DocVersion;
}

const SHOWN_LINES = 4;
const forJson = ({ id, ...version }: DocVersion): object => ({ version: id, ...version });

/** Lists the versions of a doc, prints one, says what came after one, or puts one back. Only the last changes the doc. */
export async function history(file: string, { show, since, restore, from, isJson }: HistoryFlags): Promise<void> {
  if ([show, since, restore].filter((flag) => flag !== undefined).length > 1) throw new UsageError("Use one of --show, --since and --restore.");
  if (from !== undefined && restore === undefined) throw new UsageError("--from goes with --restore. To see what came after a version, use --since.");
  const { root, path } = locate(file, process.cwd());
  const store = await openDocs(root);
  const current = await store.current(path);
  if (show !== undefined) return printVersion(store, path, show, isJson);
  if (since !== undefined) return printSince(store, path, since, current, isJson);
  if (restore !== undefined) return putBack(store, file, path, restore, from, isJson);
  const versions = await store.versions(path);
  if (versions.length === 0 && (await store.isGone(path))) throw new StoreError("missing", `"${path}" was not found, and Galley has no versions of it.`);
  if (isJson) return printJson({ file: path, current: current && forJson(current), versions: versions.map(forJson) });
  for (const version of versions) print(lineOf(version) + (version.id === current?.id ? "  (now)" : ""));
  print(`\nRead one: galley history ${quote(file)} --show <version>\nSee what came after one: galley history ${quote(file)} --since <version>`);
}

async function printVersion(store: DocStore, path: string, id: string, isJson: boolean): Promise<void> {
  const { version, markdown } = await store.version(path, id);
  if (isJson) return printJson({ file: path, ...forJson(version), markdown });
  // A file gets the exact text. A screen gets it without what could rewrite the screen.
  process.stdout.write(process.stdout.isTTY ? printable(markdown) : markdown);
}

async function printSince(store: DocStore, path: string, id: string, current: DocVersion | null, isJson: boolean): Promise<void> {
  const kept = (await store.since(path, id)).flatMap(({ version, markdown }) => (markdown === null ? [] : [{ version, parts: partsOf(markdown) }]));
  if (kept[0]?.version.id !== id) throw new StoreError("missing", `The text of version "${id}" is not kept any more.`);
  const steps = kept.slice(1).map(({ version, parts }, index): Step => ({ version, ...difference(kept[index]!.parts, parts) }));
  const now = (await store.isGone(path)) ? [] : partsOf((await store.read(path)).markdown);
  // The newest version that had it is the best one to take it from.
  const gone = new Map<string, Gone>();
  for (const { version, parts } of kept) for (const part of missingFrom(now, parts)) gone.set(part.text, { ...part, version: version.id });
  if (isJson) return printJson({ file: path, since: id, current: current && forJson(current), steps: steps.map(({ version, ...parts }) => ({ ...forJson(version), ...parts })), gone: [...gone.values()] });
  if (steps.length === 0) return print("Nothing changed since then.");
  for (const { version, added, removed } of steps) {
    print(lineOf(version));
    for (const part of removed) print(partText("-", part));
    for (const part of added) print(partText("+", part));
  }
  if (gone.size) print("\nNot in the doc any more:");
  for (const part of gone.values()) print(partText("-", part, `, in version ${part.version}`));
}

function partText(sign: string, { line, text }: Part, where = ""): string {
  const lines = text.split("\n");
  const shown = lines.slice(0, SHOWN_LINES).map((one) => `  ${sign} ${one}`);
  return [`  line ${line}${where}:`, ...shown, ...(lines.length > SHOWN_LINES ? [`  ${sign} … ${lines.length - SHOWN_LINES} more lines`] : [])].join("\n");
}

async function putBack(store: DocStore, file: string, path: string, id: string, from: string | undefined, isJson: boolean): Promise<void> {
  const name = quote(file);
  if (from === undefined && !(await store.isGone(path))) {
    throw new UsageError("Add --from <version> with the version you saw last, so that nobody's newer text is replaced.", "needs-from", `galley history ${name} --json`);
  }
  const { replaced } = await store.restore(path, id, from === undefined ? null : { version: from }).catch((error: unknown) => {
    if (!(error instanceof StoreError) || (error.code !== "conflict" && error.code !== "exists")) throw error;
    const next = from === undefined ? `galley history ${name} --json` : `galley history ${name} --since ${quote(from)}`;
    throw new UsageError("The doc has another text by now, so nothing was restored. Look at what changed first.", "changed-meanwhile", next);
  });
  const current = await store.current(path);
  if (isJson) return printJson({ file: path, restored: id, replaced, current: current && forJson(current) });
  print(`Restored ${file}.`);
  if (replaced) print(`The text it replaced is version ${replaced}. To read it: galley history ${name} --show ${replaced}`);
}

function lineOf({ id, time, what, size }: DocVersion): string {
  return `${id}  ${localTime(time)}  ${`${size.toLocaleString("en-US")} characters`.padStart(18)}  ${what}`;
}

function localTime(time: string): string {
  const date = new Date(time);
  const two = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
}
