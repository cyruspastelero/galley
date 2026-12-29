import { join } from "node:path";
import type { DocStore } from "../server/store.js";
import type { ConfluenceClient } from "./client.js";
import { type PageLink, PageLinks } from "./links.js";
import { isEdited, Places, readDocs } from "./mirror-docs.js";
import type { MirrorRecord } from "./mirrors.js";
import { PublishError } from "./publish.js";
import type { PullOptions } from "./pull.js";
import type { SpaceNode } from "./space-tree.js";

interface Owner {
  path: string;
  link: PageLink;
  release: () => Promise<void>;
}

const changed = () => new PublishError("source-changed", "Check the page in the Confluence tab. Resolve its changes or finish syncing before changing the original from My docs.");
const matches = (record: MirrorRecord, link: PageLink) => link.site === record.site && link.spaceId === record.spaceId && link.source?.accountId === record.accountId;

/** Only this mirror's own account and space can have copies in progress here. */
async function originalReplacements(root: string, record: MirrorRecord): Promise<PageLink[]> {
  const sources = await new PageLinks(root, "sources").all();
  return Object.values(sources).filter((link) => (link.replacement || link.former?.length) && matches(record, link) && link.source?.detached && !link.isGuess);
}

/** The source has its own claim. Keep an ordinary publish from starting on its mirror doc as well. */
export async function claimOriginalOwner(root: string, record: MirrorRecord, store: DocStore, links: PageLinks, source: PageLink): Promise<Owner | null> {
  if (!record.isReady || !matches(record, source) || source.isGuess) throw changed();
  const ids = new Set([source.pageId, source.replacement?.from, source.replacement?.to].filter(Boolean));
  const overlaps = ({ replacement }: PageLink) => replacement && (ids.has(replacement.from) || ids.has(replacement.to));
  const pending = (await originalReplacements(root, record)).filter(overlaps);
  if (pending.length > 1 || pending.some((link) => JSON.stringify(link) !== JSON.stringify(source))) throw changed();
  const all = Object.entries(await links.all()).filter(([, link]) => link.site === record.site);
  if (all.some(([, link]) => overlaps(link)) || record.conflicts.some(({ pageId }) => ids.has(pageId))) throw changed();
  const owners = all.filter(([, link]) => ids.has(link.pageId));
  // A newly imported page might never have been seen by this mirror. A page that disappeared is different.
  if (!owners.length && !record.nodes.some(({ id }) => ids.has(id))) return null;
  if (owners.length !== 1) throw changed();
  const [path, link] = owners[0]!;
  const interrupted = source.pageId === source.replacement?.to && link.pageId === source.replacement.from;
  if (link.spaceId !== record.spaceId || link.source || link.isGuess || link.replacement || (!interrupted && link.pageId !== source.pageId)) throw changed();
  const release = await links.claim(path);
  if (!release) throw new PublishError("busy", "Another Galley is working on the copy in the Confluence tab. Try again when it finishes.");
  try {
    const docs = await readDocs(store, links, record);
    const doc = docs.linked.get(link.pageId);
    if (!doc || doc.path !== path || JSON.stringify(link) !== JSON.stringify(doc.link) || isEdited(doc)) throw changed();
    const places = new Places(record.nodes, docs, record.homeId);
    const base = places.baseOf(link.pageId);
    if (base !== undefined && !places.isHome(link.pageId) && places.isMove(base, places.parentOf(path))) throw changed();
    if (await store.resolveFile(path) !== join(store.root, path)) throw changed();
    return { path, link, release };
  } catch (error: unknown) {
    await release();
    throw error;
  }
}

/** Only a verified replacement can transfer the mirror doc to another page. Keep its old hash until pull
 * has seen the new body, so an edit made while the request was running becomes a conflict. */
export async function followOriginal(record: MirrorRecord, links: PageLinks, owner: Owner | null, before: PageLink, after?: PageLink): Promise<string> {
  if (!after || !matches(record, after) || after.isGuess || after.source?.detached !== before.source?.detached) throw changed();
  const old = owner?.link.pageId ?? before.pageId;
  if (after.pageId === old && before.pageId === old) return old;
  if (after.former?.at(-1)?.id !== old || (before.replacement?.to && before.replacement.to !== after.pageId)) throw changed();
  if (owner && !(await links.handoffMirror(owner.path, owner.link, after))) throw changed();
  return after.pageId;
}

export function remapMirror(record: MirrorRecord, before: string, after: string): Partial<MirrorRecord> {
  const rename = (id: string): string => (id === before ? after : id);
  const nodes = record.nodes.map((node) => ({ ...node, id: rename(node.id), parentId: rename(node.parentId) }));
  const previousPaths = record.previousPaths && Object.fromEntries(Object.entries(record.previousPaths).map(([path, id]) => [path, rename(id)]));
  return { nodes, previousPaths };
}

/** A crash can leave the final source record on disk with the mirror still pointing to the old page.
 * No normal pull needs an extra request. Only check old ids still present in the mirror or the listing. */
export async function recoverOriginals(client: ConfluenceClient, record: MirrorRecord, options: PullOptions, listed: SpaceNode[]) {
  const { links, docsRoot, save } = options;
  const originals = await originalReplacements(docsRoot, record);
  const pending = originals.filter((link) => link.replacement);
  const own = Object.entries(await links.all()).filter(([, link]) => link.site === record.site && link.spaceId === record.spaceId);
  if (!originals.length) return { record, listed, pending, own: own.map(([, link]) => link) };
  const mentioned = new Set(listed.flatMap(({ id, parentId }) => [id, parentId]));
  const known = new Set(record.nodes.map(({ id }) => id));
  for (const source of originals) {
    const from = source.former?.at(-1)?.id;
    const to = source.pageId;
    if (!from || source.replacement || from === to || (!known.has(from) && !mentioned.has(from))) continue;
    const before = own.find(([, link]) => link.pageId === from);
    const after = own.find(([, link]) => link.pageId === to);
    if (after && (before || after[1].former?.at(-1)?.id !== from)) continue; // The old page may have been restored separately.
    if (!before && !after) continue;
    const old = await client.pageStatus(from);
    if (old?.spaceId !== record.spaceId || (old.status !== "trashed" && old.status !== "deleted")) continue;
    const page = await client.page(to);
    if (!page || page.id !== to || page.spaceId !== record.spaceId || page.authorId !== record.accountId || page.version < source.version) {
      if (before) throw changed();
      continue;
    }
    if (before || (known.has(from) && !known.has(to))) {
      if (options.scope) throw new PublishError("source-changed", "A page replacement was interrupted. Sync the whole personal space to finish updating the mirror.");
      if (originals.some((link) => link.former?.at(-1)?.id === from && link.pageId !== to)) throw changed();
      if (before) {
        await recoverOwner(options, before[0], before[1], source);
        before[1] = { ...before[1], pageId: to, former: source.former };
      }
      const update = remapMirror(record, from, to);
      await save(update);
      record = { ...record, ...update };
    }
    // A space listing can lag behind a page lookup, even after a successful handoff.
    listed = listed.filter(({ id }) => id !== from).map((node) => node.parentId === from ? { ...node, parentId: to } : node);
    mentioned.delete(from);
    known.delete(from);
  }
  return { record, listed, pending, own: own.map(([, link]) => link) };
}

async function recoverOwner({ store, links, check }: PullOptions, path: string, seen: PageLink, source: PageLink): Promise<void> {
  const release = await links.claim(path);
  if (!release) throw new PublishError("busy", "The mirror page is in use. Sync again when it is free.");
  try {
    check();
    if (path.startsWith(".galley/") || await store.resolveFile(path) !== join(store.root, path)) throw changed();
    if (!(await links.handoffMirror(path, seen, source))) throw changed();
  } finally {
    await release();
  }
}
