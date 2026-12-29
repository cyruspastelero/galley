import { classifyLink } from "../core/html.js";
import { applyLinks, linkEdits, type LinkEdit } from "../core/relink.js";
import { type DocStore, StoreError } from "../server/store.js";
import type { PageLinks } from "./links.js";
import type { MirrorDoc, MirrorDocs } from "./mirror-docs.js";
import { oneMoveAtATime } from "./moves-lock.js";
import type { Stray } from "./strays.js";

/** A link with an uncertain destination is left to the writer. */
async function exists(store: DocStore, path: string): Promise<boolean | undefined> {
  try {
    await store.locate(path);
    return !(await store.isGone(path));
  } catch (error: unknown) {
    if (error instanceof StoreError && error.code === "invalid") return undefined;
    throw error;
  }
}

async function needsRepair(store: DocStore, path: string, edit: LinkEdit): Promise<boolean> {
  const current = classifyLink(edit.url, path);
  if (current.kind === "local" && (await exists(store, current.path)) !== false) return false;
  const target = classifyLink(edit.text, path);
  return target.kind === "local" && (await exists(store, target.path)) === true;
}

/** Use the page ID so a second move still leads to the right document. */
export function deferredLinks(paths: Record<string, string> | undefined, docs: MirrorDocs): Map<string, string> {
  const moved = new Map<string, string>();
  for (const [from, id] of Object.entries(paths ?? {})) {
    const doc = docs.linked.get(id);
    if (doc && !doc.link.isGuess && !doc.link.replacement && doc.path !== from) moved.set(from, doc.path);
  }
  return moved;
}

/** An external rename is certain only when one unchanged file matches one missing page. */
export async function followRenames(store: DocStore, links: PageLinks, strays: Stray[], docs: MirrorDoc[], deferred: ReadonlyMap<string, string>): Promise<boolean> {
  if (!strays.length && !deferred.size) return false;
  return oneMoveAtATime(async () => {
    const moved = new Map<string, string>();
    for (const { from, to, link, isGuess } of strays) {
      if (await store.isLink(to)) continue;
      if (!(await links.moveIf(from, to, link, isGuess))) throw new StoreError("conflict", "A page link changed while syncing. Check again.");
      if (!isGuess && !link.isGuess && !from.startsWith(".galley/")) moved.set(from, to);
    }
    if (!moved.size && !deferred.size) return false;
    // Only a fresh move changes where this document's own relative links started.
    const previous = new Map([...moved].map(([from, to]) => [to, from]));
    for (const [from, to] of deferred) if (!moved.has(from)) moved.set(from, to);
    let changed = false;
    for (const { path, hash, link } of docs) {
      if (!hash || link?.isGuess || link?.replacement || await store.isLink(path)) continue;
      const doc = await store.read(path);
      if (doc.hash !== hash || !doc.markdown.includes("]")) continue;
      const edits: LinkEdit[] = [];
      for (const edit of linkEdits(doc.markdown, previous.get(path) ?? path, path, moved)) {
        if (await needsRepair(store, path, edit)) edits.push(edit);
      }
      if (!edits.length) continue;
      const saved = await store.save(path, applyLinks(doc.markdown, edits), hash);
      if (link?.hash === hash) await links.swap(path, link, { ...link, hash: saved.hash });
      changed = true;
    }
    return changed;
  });
}
