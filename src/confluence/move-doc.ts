import { posix } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { relink } from "../core/relink.js";
import type { Doc } from "../core/types.js";
import { type DocStore, StoreError } from "../server/store.js";
import type { PageLinks } from "./links.js";
import { oneMoveAtATime } from "./moves-lock.js";

/**
 * Moves a doc, and the docs in the folder of the same name, which are the pages under it. Their links, and links to them,
 * keep leading to the same place, and every doc keeps its Confluence page.
 */
export function moveDoc(store: DocStore, links: PageLinks, from: string, to: string): Promise<Doc> {
  return oneMoveAtATime(async () => {
    const moved = await plannedMoves(store, from, to);
    if (moved.size > 1 && foldCase(from) === foldCase(to)) {
      throw new StoreError("invalid", `"${from}" has docs under it, so Galley cannot change only the letter case of its name. Choose another name.`);
    }
    await moveDocs(store, links, moved);
    return store.read(to);
  });
}

/** Moves exactly these docs, from old path to new one. */
export function moveDocs(store: DocStore, links: PageLinks, moved: ReadonlyMap<string, string>, included?: (path: string) => boolean): Promise<void> {
  return oneMoveAtATime(() => moveAll(store, links, moved, included));
}

async function moveAll(store: DocStore, links: PageLinks, moved: ReadonlyMap<string, string>, included?: (path: string) => boolean): Promise<void> {
  const paths = (await store.list()).map(({ path }) => path);
  // Everything is checked first, ignoring letter case as Macs and Windows do, so a move never stops halfway.
  const staying = new Set(paths.filter((path) => !moved.has(path)).map(foldCase));
  const taken = [...moved.values()].find((path) => staying.has(foldCase(path)));
  if (taken) throw new StoreError("exists", `"${taken}" already exists. Choose another name.`);
  await renameAll(store, links, inSafeOrder(moved));
  const back = new Map([...moved].map(([source, target]) => [target, source]));
  const busy: string[] = [];
  for (const path of new Set([...moved.values(), ...paths.filter((item) => !moved.has(item))])) {
    if (included && (!included(path) || await store.isLink(path))) continue;
    if (!(await updateLinks(store, links, path, back.get(path) ?? path, moved))) busy.push(path);
  }
  if (busy.length) throw new StoreError("conflict", `The docs were moved, but ${busy.join(", ")} kept changing, so links in there may still have the old address.`);
}

/** A doc can move into a folder below its own. Then the deepest docs go first, to make room for the others. */
function inSafeOrder(moved: ReadonlyMap<string, string>): [string, string][] {
  const goesDeeper = [...moved].some(([source, target]) => target.length > source.length);
  return [...moved].sort(([a], [b]) => (goesDeeper ? b.length - a.length : a.length - b.length));
}

async function renameAll(store: DocStore, links: PageLinks, moves: [string, string][]): Promise<void> {
  const done: [string, string][] = [];
  try {
    for (const [source, target] of moves) {
      await store.rename(source, target);
      done.push([source, target]);
      await links.move(source, target);
    }
  } catch (error: unknown) {
    for (const [source, target] of done.reverse()) {
      await store.rename(target, source);
      await links.move(target, source);
    }
    throw error;
  }
}

function foldCase(path: string): string {
  return path.normalize("NFC").toLowerCase();
}

export async function plannedMoves(store: DocStore, from: string, to: string): Promise<Map<string, string>> {
  const paths = (await store.list()).map(({ path }) => path);
  const [folder, target] = [from, to].map((path) => `${path.replace(/\.md$/i, "")}/`) as [string, string];
  const isParent = posix.basename(from).toLowerCase() !== "index.md" && folder !== target;
  const children = isParent ? paths.filter((path) => path.startsWith(folder) && path !== to) : [];
  return new Map([[from, to], ...children.map((path) => [path, target + path.slice(folder.length)] as const)]);
}

const ATTEMPTS = 5;

/** False when somebody else kept saving the doc. Their text always wins, and the other docs still get their new links. */
async function updateLinks(store: DocStore, links: PageLinks, path: string, before: string, moved: ReadonlyMap<string, string>): Promise<boolean> {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    try {
      const doc = await store.read(path);
      const markdown = relink(doc.markdown, before, path, moved);
      if (markdown === doc.markdown) return true;
      const saved = await store.save(path, markdown, doc.hash);
      // The page says the same as before, so the doc must not start to look edited.
      const link = (await links.all())[path];
      if (link?.hash === doc.hash) await links.set(path, { ...link, hash: saved.hash });
      return true;
    } catch (error: unknown) {
      if (!(error instanceof StoreError)) throw error;
      if (error.code !== "conflict") return true; // Gone or unreadable, so there is nothing to update in it.
      await sleep(attempt * 20);
    }
  }
  return false;
}
