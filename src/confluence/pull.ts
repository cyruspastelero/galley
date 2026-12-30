import type { SyncProgress } from "../core/progress.js";
import { type DocStore, StoreError } from "../server/store.js";
import { type ConfluenceClient, ConfluenceError } from "./client.js";
import { Importer } from "./import.js";
import type { PageLink, PageLinks } from "./links.js";
import { isEdited, type LinkedDoc, readDocs } from "./mirror-docs.js";
import type { MirrorRecord, StoredConflict } from "./mirrors.js";
import { recoverOriginals } from "./original-mirror.js";
import { Placement } from "./placement.js";
import { PullScope } from "./pull-scope.js";
import { inChunks } from "./push.js";
import { isOurCopy } from "./replace-copy.js";
import { readSpace, type SpaceNode } from "./space-tree.js";

export interface PullOptions {
  store: DocStore;
  links: PageLinks;
  /** The folder the mirror is in. */
  docsRoot: string;
  /** What pages were under before they were just moved, by id. Confluence may still answer with that. */
  stale?: ReadonlyMap<string, string>;
  /** Runs once Confluence has answered, before anything here is looked at. The first time it brings in the docs that are pages. */
  adopt: () => Promise<void>;
  /** Runs before every step, and throws to stop there. */
  check: () => void;
  onProgress?: (value: SyncProgress) => void;
  /** Undefined for a regular sync, null for the whole personal space, or a folder within it. */
  scope?: string | null;
  /** Keeps what is known so far, so a sync that stops halfway does not look like changes made here. */
  save: (values: Partial<MirrorRecord>) => Promise<void>;
}
/** "present" when the page is still in the space, "gone" when Confluence says it is not, "unknown" when it does not say. */
type Fate = { state: "present" } | { state: "unknown" } | { state: "gone"; reason: string; isDeleted?: true };

/** Makes the mirror folder match the space. Everything is asked first, so a request that fails changes nothing here. */
export async function pull(client: ConfluenceClient, record: MirrorRecord, options: PullOptions): Promise<void> {
  const { store, links, docsRoot, stale = new Map(), adopt, check, save, onProgress } = options;
  onProgress?.({ phase: "listing", completed: 0, total: 0, path: "" });
  let known = new Map(record.nodes.map((node) => [node.id, node]));
  const { name: spaceName, homePageId: homeId } = await client.space(record.spaceId);
  const listed = await readSpace(client, record.spaceId, homeId, known, onProgress);
  await adopt();
  const recovered = await recoverOriginals(client, record, options, listed);
  if (recovered.record !== record) known = new Map(recovered.record.nodes.map((node) => [node.id, node]));
  record = recovered.record;
  const { space, unfinished } = await hideReplaced(client, recovered.listed, recovered.own, recovered.pending);
  const pages = new Map(space.filter(({ kind }) => kind === "page").map(({ id, parentId }) => [id, parentId]));
  const docs = await readDocs(store, links, record);
  const { linked } = docs;
  const scope = options.scope === undefined ? undefined : new PullScope(options.scope, docs, record, space);
  if (pages.size === 0 && linked.size > 0) throw new ConfluenceError(502, `Confluence listed no pages at all in "${spaceName}", so nothing was changed here.`);
  const missing = [...linked.keys()].filter((id) => !pages.has(id) && (!scope || scope.has(id)));
  // An interrupted My docs handoff can leave the mirror pointing at the old page after it went to the trash.
  const replacing = new Set(recovered.pending.flatMap(({ replacement }) => [replacement?.from, replacement?.to]));
  const fates = new Map(await inChunks(missing, async (id) => [id, replacing.has(id) ? { state: "present" as const } : await fateOf(client, id, record.spaceId)] as const));

  const placed = await new Placement(store, links, { ...record, homeId }, docsRoot, stale, check, scope).run(space);
  if (scope) await inChunks(placed.wanted, ({ path }) => scope.check(store, path));
  const kept = [...fates].flatMap(([id, { state }]) => (state !== "gone" && known.has(id) ? [known.get(id)!] : []));
  if (scope?.folder) {
    const present = new Set(placed.nodes.map(({ id }) => id));
    kept.push(...record.nodes.filter(({ id }) => !scope.has(id) && !present.has(id)));
    placed.conflicts.push(...record.conflicts.filter(({ pageId }) => !scope.has(pageId)));
  }
  const nodes: SpaceNode[] = [...placed.nodes, ...kept];
  await save({ nodes, spaceName, homeId, previousPaths: placed.previousPaths });

  const { conflicts, problems, rereads } = placed;
  for (const [id, reason] of unfinished) if (!scope || scope.has(id)) problems.push(reason);
  const reread = new Set<string>();
  const items = await new Importer(client, record.site, store, links).bring(placed.wanted, {
    before: check,
    onProgress,
    spaceId: record.spaceId,
    ...(scope?.folder ? { parents: pages } : {}),
  });
  items.forEach(({ path, title, result, reason, isUnread, diagrams = [] }, index) => {
    const { id: pageId, link } = placed.wanted[index]!;
    if (rereads.has(pageId) && !isUnread) reread.add(pageId);
    for (const { name, file, problem } of diagrams) if (!file) problems.push(`The draw.io diagram "${name}" of "${title}" was not copied: ${problem}`);
    if (result !== "skipped" || reread.has(pageId)) return;
    if (link && !isUnread) conflicts.push({ pageId, path, title, reason, isMoved: false });
    else problems.push(`"${title}" was not copied: ${reason}`);
  });
  for (const [pageId, fate] of fates) {
    check();
    const conflict = await settleMissing(pageId, fate, options, record, scope);
    if (conflict) conflicts.push(conflict);
  }
  const error = problems.length ? problems.join(" ") : null;
  const status = scope?.folder ? {} : { lastSyncedAt: new Date().toISOString(), error, errorCode: error && "incomplete" };
  await save({ nodes: nodes.map((node) => (reread.has(node.id) ? { ...node, reread: node.version } : node)), conflicts, ...status });
  if (options.scope !== undefined && error) throw new ConfluenceError(502, error);
}

/** While a page is being replaced there are two of it, and only the one its doc has counts. */
async function hideReplaced(client: ConfluenceClient, listed: SpaceNode[], links: PageLink[], pending: PageLink[]): Promise<{ space: SpaceNode[]; unfinished: Map<string, string> }> {
  let space = listed;
  const unfinished = new Map<string, string>();
  const owners = new Set(links.map(({ pageId }) => pageId));
  for (const link of [...links, ...pending]) {
    const { replacement } = link;
    if (!replacement) continue;
    const { from, fromUrl, to, temporary, title } = replacement;
    // After an interruption the source may have switched ids while its mirror doc still has the old one.
    const pageId = link.source && owners.has(from) ? from : link.pageId;
    let other = pageId === from ? to : from;
    if (!other) {
      const candidate = listed.find((node) => node.kind === "page" && node.title === temporary && node.id !== from);
      if (candidate && !link.source) other = candidate.id;
      else if (candidate) {
        // A lost create response leaves only the private marker as proof. The title alone belongs to anyone.
        const page = await client.page(candidate.id);
        if (page && page.authorId === link.source?.accountId && await isOurCopy(client, page, replacement)) other = candidate.id;
      }
    }
    if (other) space = space.filter(({ id }) => id !== other).map((node) => (node.parentId === other ? { ...node, parentId: pageId } : node));
    unfinished.set(pageId, link.source
      ? `Finish replacing "${title}" from its copy in My docs. The old page is ${fromUrl}`
      : `"${title}" is not replaced yet. Choose "Replace with a fresh page" in its menu, or run "galley replace", to go on. The old page is ${fromUrl}`);
  }
  return { space, unfinished };
}

/** A page is only gone when Confluence says where it went. "Not found" can also mean that this account may not see it. */
async function fateOf(client: ConfluenceClient, id: string, spaceId: string): Promise<Fate> {
  const found = await client.pageStatus(id);
  if (!found) return { state: "unknown" };
  if (found.status === "trashed" || found.status === "deleted") return { state: "gone", reason: "Its page was deleted in Confluence.", isDeleted: true };
  if (found.spaceId !== spaceId) return { state: "gone", reason: "Its page was moved to another space, and the doc has edits." };
  if (found.status === "archived") return { state: "gone", reason: "Its page was archived in Confluence, and the doc has edits." };
  return { state: "present" };
}

async function settleMissing(pageId: string, fate: Fate, { store, links }: PullOptions, record: MirrorRecord, scope?: PullScope): Promise<StoredConflict | null> {
  if (fate.state === "present") return null;
  const doc: LinkedDoc | undefined = (await readDocs(store, links, record)).linked.get(pageId);
  if (!doc) return null;
  await scope?.check(store, doc.path);
  const conflict = { pageId, path: doc.path, title: doc.title, isMoved: false };
  // Deleting a page there says nothing about the copy here, so the reader decides about both.
  if (fate.state === "gone" && fate.isDeleted) return { ...conflict, reason: fate.reason, isGone: true };
  if (fate.state === "unknown") return { ...conflict, isGone: true, reason: "Confluence cannot find its page any more. It may have been deleted for good, or hidden from your account." };
  if (isEdited(doc)) return { ...conflict, reason: fate.reason };
  try {
    await store.trash(doc.path, doc.link.hash);
  } catch (error: unknown) {
    if (error instanceof StoreError) return { ...conflict, reason: fate.reason }; // Edited at this moment.
    throw error;
  }
  // The page is already gone. With its link kept, the next push would plan to delete it.
  await links.remove(doc.path);
  return null;
}
