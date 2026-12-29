import { type DocStore, StoreError } from "../server/store.js";
import { type ConfluenceClient, ConfluenceError } from "./client.js";
import { Importer } from "./import.js";
import type { PageLink, PageLinks } from "./links.js";
import { isEdited, type LinkedDoc, readDocs } from "./mirror-docs.js";
import type { MirrorRecord, StoredConflict } from "./mirrors.js";
import { Placement } from "./placement.js";
import { inChunks } from "./push.js";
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
  /** Keeps what is known so far, so a sync that stops halfway does not look like changes made here. */
  save: (values: Partial<MirrorRecord>) => Promise<void>;
}
/** "present" when the page is still in the space, "gone" when Confluence says it is not, "unknown" when it does not say. */
type Fate = { state: "present" } | { state: "unknown" } | { state: "gone"; reason: string };

/** Makes the mirror folder match the space. Everything is asked first, so a request that fails changes nothing here. */
export async function pull(client: ConfluenceClient, record: MirrorRecord, options: PullOptions): Promise<void> {
  const { store, links, docsRoot, stale = new Map(), adopt, check, save } = options;
  const known = new Map(record.nodes.map((node) => [node.id, node]));
  const { name: spaceName, homePageId: homeId } = await client.space(record.spaceId);
  const listed = await readSpace(client, record.spaceId, homeId, known);
  await adopt();
  const { space, unfinished } = hideReplaced(listed, Object.values(await links.all()));
  const pages = new Set(space.filter(({ kind }) => kind === "page").map(({ id }) => id));
  const { linked } = await readDocs(store, links, record);
  if (pages.size === 0 && linked.size > 0) throw new ConfluenceError(502, `Confluence listed no pages at all in "${spaceName}", so nothing was changed here.`);
  const missing = [...linked.keys()].filter((id) => !pages.has(id));
  const fates = new Map(await inChunks(missing, async (id) => [id, await fateOf(client, id, record.spaceId)] as const));

  const placed = await new Placement(store, links, { ...record, homeId }, docsRoot, stale, check).run(space);
  const kept = [...fates].flatMap(([id, { state }]) => (state !== "gone" && known.has(id) ? [known.get(id)!] : []));
  const nodes: SpaceNode[] = [...placed.nodes, ...kept];
  await save({ nodes, spaceName, homeId });

  const { conflicts, problems, rereads } = placed;
  problems.push(...unfinished);
  const reread = new Set<string>();
  const items = await new Importer(client, record.site, store, links).bring(placed.wanted, { before: check });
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
    const conflict = await settleMissing(pageId, fate, options, record);
    if (conflict) conflicts.push(conflict);
  }
  const error = problems.length ? problems.join(" ") : null;
  await save({ nodes: nodes.map((node) => (reread.has(node.id) ? { ...node, reread: node.version } : node)), conflicts, lastSyncedAt: new Date().toISOString(), error, errorCode: error && "incomplete" });
}

/** While a page is being replaced there are two of it, and only the one its doc has counts. */
function hideReplaced(listed: SpaceNode[], links: PageLink[]): { space: SpaceNode[]; unfinished: string[] } {
  let space = listed;
  const unfinished: string[] = [];
  for (const { pageId, replacement } of links) {
    if (!replacement) continue;
    const { from, fromUrl, to, temporary, title } = replacement;
    const other = pageId === from ? (to || listed.find((node) => node.title === temporary)?.id) : from;
    space = space.filter(({ id }) => id !== other).map((node) => (node.parentId === other ? { ...node, parentId: pageId } : node));
    unfinished.push(`"${title}" is not replaced yet. Choose "Replace with a fresh page" in its menu, or run "galley replace", to go on. The old page is ${fromUrl}`);
  }
  return { space, unfinished };
}

/** A page is only gone when Confluence says where it went. "Not found" can also mean that this account may not see it. */
async function fateOf(client: ConfluenceClient, id: string, spaceId: string): Promise<Fate> {
  const found = await client.pageStatus(id);
  if (!found) return { state: "unknown" };
  if (found.status === "trashed" || found.status === "deleted") return { state: "gone", reason: "Its page was deleted in Confluence, and the doc has edits." };
  if (found.spaceId !== spaceId) return { state: "gone", reason: "Its page was moved to another space, and the doc has edits." };
  if (found.status === "archived") return { state: "gone", reason: "Its page was archived in Confluence, and the doc has edits." };
  return { state: "present" };
}

async function settleMissing(pageId: string, fate: Fate, { store, links }: PullOptions, record: MirrorRecord): Promise<StoredConflict | null> {
  if (fate.state === "present") return null;
  const doc: LinkedDoc | undefined = (await readDocs(store, links, record)).linked.get(pageId);
  if (!doc) return null;
  const conflict = { pageId, path: doc.path, title: doc.title, isMoved: false };
  if (fate.state === "unknown") return { ...conflict, reason: "Confluence cannot find its page any more. It may have been deleted for good, or hidden from your account." };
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
