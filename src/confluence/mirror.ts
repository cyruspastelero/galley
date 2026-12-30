import { mkdir, rmdir } from "node:fs/promises";
import { join, posix } from "node:path";
import type { SyncProgress } from "../core/progress.js";
import { type DocStore, StoreError } from "../server/store.js";
import { type ConfluenceClient, ConfluenceError, type Person } from "./client.js";
import { ImportError, type ImportedPage, Importer, type ImportOptions } from "./import.js";
import { ImportSources } from "./import-source.js";
import { type PageLink, PageLinks } from "./links.js";
import { keepStrays } from "./strays.js";
import { findChanges, isEdited, type MirrorChange, originOf, Places, readDocs } from "./mirror-docs.js";
import { addToMirror, adoptLinked, chooseFolder, copyFromMirror } from "./mirror-files.js";
import { oneMoveAtATime } from "./moves-lock.js";
import { claimOriginalOwner, followOriginal, remapMirror } from "./original-mirror.js";
import { assertAccount, assertSynced, type FoundMirror, isRunning, isStarted, mirrorAbove, type MirrorRecord, Mirrors, mirrorsBelow } from "./mirrors.js";
import { Publisher, PublishError, type PublishRequest, type PublishResult } from "./publish.js";
import { pull } from "./pull.js";
import { checkScope, selected } from "./push-scope.js";
import { type CancelPlan, type CancelResult, ReplaceCanceller } from "./replace-cancel.js";
import { type ReplaceOptions, type ReplacePlan, Replacer, type ReplaceResult } from "./replace.js";
import { type DrawnPictures, Pusher, type PushOptions, type PushPlan, type PushResult, type PushStep } from "./push.js";

export interface Session {
  client: ConfluenceClient;
  person: Person;
  site: string;
}
/** What is known here, without asking Confluence. Every path is relative to the docs root. */
export interface MirrorView {
  folder: string;
  site: string;
  spaceName: string;
  spaceUrl: string;
  isSynced: boolean;
  isRunning: boolean;
  lastSyncedAt: string | null;
  error: string | null;
  errorCode: string | null;
  /** Docs in Confluence's order, and folders there without docs, which end in "/". */
  order: string[];
  folders: Record<string, string>;
  /** Confluence folders that have no document of their own, keyed by local path. */
  folderIds: Record<string, string>;
  /** Which page each doc is. A page keeps its id when it moves, and its doc does not keep its path. */
  pageIds: Record<string, string>;
  changes: MirrorChange[];
  /** `isMoved` when it is about the place of the page, which only a push can change. */
  conflicts: { path: string; title: string; reason: string; isMoved: boolean }[];
}

const BUSY_WAIT_MS = 60_000;

export function codeOf(error: unknown): string {
  if (error instanceof PublishError || error instanceof StoreError) return error.code;
  if (error instanceof ConfluenceError) return error.code;
  return error instanceof ImportError ? "usage" : "failed";
}

/** The folder of a docs root that copies the connected person's own space, and everything that can be done with it. */
export class Mirror {
  private readonly mirrors = new Mirrors();
  private readonly links: PageLinks;
  private syncing: Promise<void> | null = null;
  private isStopped = false;

  constructor(
    private readonly store: DocStore,
    private readonly onChange: () => void = () => undefined,
    private readonly onProgress: (value: SyncProgress | null) => void = () => undefined,
  ) {
    this.links = new PageLinks(store.root);
  }

  record(): Promise<MirrorRecord | null> {
    return this.mirrors.of(this.store.root);
  }

  async view(): Promise<MirrorView | null> {
    try {
      const record = await this.record();
      return record && isStarted(record) ? await this.describe(record) : null;
    } catch (error: unknown) {
      if (!(error instanceof PublishError) || error.code !== "damaged") throw error;
      // Not null: without a mirror every doc may be published.
      const { folder, site } = await this.mirrors.salvage();
      const nothing = { spaceName: "Confluence", isSynced: false, isRunning: false, lastSyncedAt: null, order: [], folders: {}, folderIds: {}, pageIds: {}, changes: [], conflicts: [] };
      return { ...nothing, folder, site, spaceUrl: site && `https://${site}/wiki`, error: error.message, errorCode: error.code };
    }
  }

  private async describe(record: MirrorRecord): Promise<MirrorView> {
    const { folder, site, spaceName, spaceKey, isSynced, lastSyncedAt, error, errorCode } = record;
    const view = { folder, site, spaceName, spaceUrl: `https://${site}/wiki/spaces/${encodeURIComponent(spaceKey)}`, isSynced, isRunning: isRunning(record) && record.running?.isSync === true, lastSyncedAt, error, errorCode };
    const own = await this.own(record).catch((problem: unknown) => {
      if (problem instanceof StoreError) return problem;
      throw problem;
    });
    // Without its folder every page would look deleted here.
    if (own instanceof StoreError) return { ...view, error: own.message, errorCode: own.code, order: [], folders: {}, folderIds: {}, pageIds: {}, changes: [], conflicts: [] };
    const docs = await readDocs(own.store, own.links, record);
    const places = new Places(record.nodes, docs, record.homeId);
    const titles = new Map(record.nodes.map(({ id, title }) => [id, title]));
    // During a copy, pages whose files have not arrived yet also reserve paths in Places.
    const folders = [...places.folderPaths()].filter(([, id]) => !view.isRunning || places.folder(id)?.kind === "folder");
    const out = (path: string): string => posix.join(folder, path);
    const paths = record.nodes.flatMap(({ id, kind }) => {
      if (kind === "page") return docs.linked.get(id)?.path ?? [];
      const inside = places.folderFor(id);
      return inside && !docs.docs.some(({ path }) => path.startsWith(`${inside}/`)) ? `${inside}/` : [];
    });
    return {
      ...view,
      order: paths.map(out),
      folders: Object.fromEntries(folders.map(([path, id]) => [out(path), titles.get(id) ?? path])),
      folderIds: Object.fromEntries(folders.filter(([, id]) => places.folder(id)?.kind === "folder").map(([path, id]) => [out(path), id])),
      pageIds: Object.fromEntries([...docs.linked].map(([id, { path }]) => [out(path), id])),
      changes: findChanges(docs, places, record.nodes, new Set(record.conflicts.map(({ pageId }) => pageId))).map((change) => ({ ...change, path: out(change.path) })),
      conflicts: record.conflicts.map(({ pageId, path, title, reason, isMoved, isGone }) => ({ path: out(docs.linked.get(pageId)?.path ?? path), title, reason, isMoved, ...(isGone ? { isGone } : {}) })),
    };
  }

  /** Makes the mirror and fills it. When there is one already, this only syncs it. */
  async start(session: Session): Promise<void> {
    const before = await this.record();
    if (!before) await this.create(session);
    else await this.forgetMissing(before);
    const { folder } = await this.require();
    const made = await mkdir(join(this.store.root, folder), { recursive: true });
    try {
      await this.sync(session);
    } catch (error: unknown) {
      await this.giveUp(made !== undefined ? folder : null);
      throw error;
    }
  }

  /** A first sync that failed before it changed anything must not stop docs from being published. */
  private async giveUp(made: string | null): Promise<void> {
    const left = await this.mirrors.change(this.store.root, (record) => (record && !isStarted(record) ? null : record));
    if (left) return;
    if (made !== null) {
      await rmdir(join(this.store.root, made)).catch((error: unknown) => {
        const isUsed = error instanceof Error && "code" in error && (error.code === "ENOTEMPTY" || error.code === "ENOENT");
        if (!isUsed) throw error;
      });
    }
    this.onChange();
  }

  /** When the whole folder was deleted, starting again brings everything back. It must not look like docs deleted here. */
  private async forgetMissing(record: MirrorRecord): Promise<void> {
    assertSynced(record);
    try {
      await this.own(record);
    } catch (error: unknown) {
      if (!(error instanceof StoreError) || error.code !== "missing") throw error;
      for (const path of Object.keys(await this.links.all())) if (path.startsWith(`${record.folder}/`)) await this.links.remove(path);
    }
  }

  private async create({ client, person, site }: Session): Promise<void> {
    const { root } = this.store;
    const other = (await mirrorAbove(root)) ?? (await mirrorsBelow(root))[0];
    if (other) throw new PublishError("nested", `The folder ${other.root} already has a copy of a space. Open that folder instead.`);
    const key = await client.personalSpace();
    const space = key === null ? null : await client.spaceByKey(key);
    if (!space) throw new ImportError("Your Confluence account has no personal space.");
    const base = { site, accountId: person.accountId, spaceId: space.id, spaceKey: space.key, spaceName: space.name, homeId: null };
    const folder = await chooseFolder(this.store, this.links, base);
    const empty = { isSynced: true, isReady: false, lastSyncedAt: null, error: null, errorCode: null, nodes: [], conflicts: [], running: null };
    await this.mirrors.change(root, (record) => record ?? { ...base, folder, ...empty });
    this.onChange();
  }

  /** Brings what changed in Confluence. `waitMs` is how long to wait for a push, or for another Galley. */
  sync(session: Session, waitMs = BUSY_WAIT_MS): Promise<void> {
    this.syncing ??= this.runSync(session, waitMs).finally(() => (this.syncing = null));
    return this.syncing;
  }

  private async runSync(session: Session, waitMs: number): Promise<void> {
    const record = await this.require();
    assertSynced(record);
    await this.reporting(async () => assertAccount(record, { site: session.site, accountId: session.person.accountId }));
    await this.exclusive(true, waitMs, () => this.reporting(() => this.pull(session)));
  }

  /** Keeps the reason a sync failed, so it can be shown later. */
  private async reporting(work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error: unknown) {
      await this.fail(error);
      throw error;
    }
  }

  async fail(error: unknown): Promise<void> {
    if (this.isStopped || (error instanceof PublishError && error.code === "damaged")) return; // It cannot be written down, and `view` says it anyway.
    const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : codeOf(error);
    await this.mirrors.update(this.store.root, { error: error instanceof Error ? error.message : String(error), errorCode: code });
    this.onChange();
  }

  private async pull({ client }: Session, stale: ReadonlyMap<string, string> = new Map(), scope?: string | null): Promise<void> {
    const record = await this.require();
    assertSynced(record); // It may have been turned off during the wait.
    const adopt = async (): Promise<void> => {
      if (record.isReady) return;
      await adoptLinked(this.store, this.links, record);
      await this.mirrors.update(this.store.root, { isReady: true });
    };
    const save = (values: Partial<MirrorRecord>): Promise<void> => this.mirrors.update(this.store.root, values);
    await pull(client, record, { ...(await this.own(record)), docsRoot: this.store.root, stale, adopt, check: () => this.assertRunning(), save, onProgress: this.onProgress, scope });
  }

  async setSynced(isSynced: boolean, session: Session | null): Promise<void> {
    const record = await this.require();
    if (!isSynced) {
      // Waits for a sync or push that is running, so nothing changes any more once this returns.
      await this.exclusive(false, BUSY_WAIT_MS, () => this.mirrors.update(this.store.root, { isSynced: false, error: null, errorCode: null }));
      return;
    }
    if (!session) throw new PublishError("not-connected", "Connect to Confluence first.");
    assertAccount(record, { site: session.site, accountId: session.person.accountId });
    await this.mirrors.update(this.store.root, { isSynced: true });
    this.onChange();
    await this.sync(session);
  }

  async add(path: string, under: string | null, underId?: string): Promise<string> {
    await this.store.locate(path);
    if (under !== null) await this.store.locate(under);
    await this.require();
    return this.exclusive(false, BUSY_WAIT_MS, () => oneMoveAtATime(async () => {
      const record = await this.require();
      const own = await this.own(record);
      const docs = await readDocs(own.store, own.links, record);
      const places = new Places(record.nodes, docs, record.homeId);
      if (under !== null) {
        const inside = this.inside(record, under);
        const page = docs.docs.find((doc) => doc.path === inside);
        const id = page ? page.link?.pageId : places.folderPaths().get(inside);
        if ((!page && !id) || (underId !== undefined && id !== underId)) {
          throw new StoreError("conflict", "That location changed. Choose the folder or page again.");
        }
      }
      // Keep the new document's review separate from empty folders, pending
      // deletions and page links still waiting to follow a move on disk.
      const reserved = [
        ...[...places.folderPaths().keys()].map((path) => path + "/"),
        ...[...docs.deleted.values()].map(({ path }) => originOf(path)),
        ...docs.strayed.map(({ from }) => originOf(from)),
      ];
      const home = docs.linked.get(record.homeId ?? "");
      const parent = under ?? (home ? `${record.folder}/${home.path}` : null);
      return addToMirror(this.store, this.links, record, path, parent, reserved);
    }));
  }

  async copy(path: string): Promise<{ path: string; leftOut: number }> {
    await this.store.locate(path);
    return copyFromMirror(this.store, this.links, await this.require(), path);
  }

  /** Takes Confluence's version of a doc in a conflict. The one here goes to the trash first. */
  async resolve(path: string, session: Session): Promise<void> {
    await this.store.locate(path);
    const before = await this.require();
    assertAccount(before, { site: session.site, accountId: session.person.accountId });
    assertSynced(before);
    await this.exclusive(true, BUSY_WAIT_MS, async () => {
      const record = await this.require();
      assertSynced(record);
      const own = await this.own(record);
      const docs = await readDocs(own.store, own.links, record);
      await keepStrays(own.links, docs.strayed);
      const conflict = record.conflicts.find(({ pageId, path: old }) => posix.join(record.folder, docs.linked.get(pageId)?.path ?? old) === path);
      if (!conflict) throw new PublishError("no-conflict", `"${path}" is not in conflict with Confluence any more.`);
      const { pageId, isMoved } = conflict;
      const page = await session.client.pageStatus(pageId);
      const doc = docs.linked.get(pageId);
      if (!doc) {
        for (const [old, link] of Object.entries(await own.links.all())) if (link.pageId === pageId && link.site === record.site) await own.links.remove(old);
      } else if (page?.status !== "current" || page.spaceId !== record.spaceId) {
        await own.store.trash(doc.path);
        await own.links.remove(doc.path);
      } else {
        const version = record.nodes.find(({ id }) => id === pageId)?.version ?? 0;
        if (isEdited(doc) || version > doc.link.version) {
          await own.store.copyToTrash(doc.path);
          // Said to be the text of an old import, so it may be replaced. If it changes before that, it is not.
          const link = { ...doc.link, version: -1, hash: doc.hash, isImported: true };
          const planned = { id: pageId, title: doc.title, path: doc.path, link };
          const [item] = await new Importer(session.client, record.site, own.store, own.links).bring([planned], { spaceId: record.spaceId });
          if (item?.result === "skipped") throw new ConfluenceError(502, `Nothing was replaced. ${item.reason}`);
        }
        if (isMoved) await this.agree(record, new Map([[pageId, new Places(record.nodes, docs, record.homeId).parentOf(doc.path)]]));
      }
      await this.reporting(() => this.pull(session));
    });
  }

  /** Makes a doc whose page was deleted a new one again. Confluence gets its page from the push plan, once that is approved. */
  async putBack(path: string, session: Session): Promise<void> {
    await this.store.locate(path);
    await this.sending(session, async (record, own) => {
      const docs = await readDocs(own.store, own.links, record);
      await keepStrays(own.links, docs.strayed);
      const inside = this.inside(record, path);
      const conflict = record.conflicts.find(({ pageId, isGone }) => isGone && docs.linked.get(pageId)?.path === inside);
      const doc = conflict && docs.linked.get(conflict.pageId);
      if (!doc) throw new PublishError("no-conflict", `The page of "${path}" is not known to be deleted. Sync, then look again.`);
      const { pageId } = doc.link;
      const page = await session.client.pageStatus(pageId);
      if (page && page.status !== "trashed" && page.status !== "deleted") {
        throw new PublishError("plan-changed", "This page is no longer in Confluence’s trash. Sync to see where it is now.", doc.link.url);
      }
      const parentId = new Places(record.nodes, docs, record.homeId).parentOf(inside);
      const parent = record.conflicts.find((other) => other.isGone && other.pageId === parentId);
      if (parent) throw new PublishError("parent-gone", `It goes under "${parent.title}", which was deleted too. Put that page back first.`);
      const link = (await own.links.all())[inside];
      if (link?.pageId !== pageId || !(await own.links.putBack(inside, link))) throw new PublishError("plan-changed", "This doc changed. Sync, then try again.");
      await this.mirrors.update(this.store.root, {
        nodes: record.nodes.filter(({ id }) => id !== pageId),
        conflicts: record.conflicts.filter((other) => other.pageId !== pageId),
      });
    });
  }

  /** Notes that both sides now have these pages under these parents. */
  private agree(record: MirrorRecord, parents: ReadonlyMap<string, string>): Promise<void> {
    return this.mirrors.update(this.store.root, { nodes: record.nodes.map((node) => ({ ...node, parentId: parents.get(node.id) ?? node.parentId })) });
  }

  /** One page that is in Confluence already. A new one needs a place in the tree, which only the push plan shows. */
  async publish(request: PublishRequest, session: Session): Promise<PublishResult> {
    return this.sending(session, async (record, own) => {
      const path = this.inside(record, request.path);
      const { docs, strayed } = await readDocs(own.store, own.links, record);
      const doc = docs.find((item) => item.path === path);
      // Without its link, a doc moved by hand would be taken for another one, and its page rebuilt from nothing.
      await keepStrays(own.links, strayed.filter(({ to }) => to === path));
      if (doc && !doc.link) throw new PublishError("new-page", "This doc is not in Confluence yet. Review the changes and push them to make its page.");
      const result = await this.publisher(session, own).publish({ ...request, path });
      await this.refresh(session);
      return result;
    });
  }

  /** An explicit My docs write to a page of this space. The mirror only reads Confluence afterwards. */
  async withOriginal<T>(session: Session, source: PageLink, readSource: () => Promise<PageLink | undefined>, work: () => Promise<T>): Promise<T> {
    return this.sending(session, async (record, own) => {
      const owner = await claimOriginalOwner(this.store.root, record, own.store, own.links, source);
      try {
        if (JSON.stringify(await readSource()) !== JSON.stringify(source)) throw new PublishError("source-changed", "The original changed. Check the source again.");
        const result = await work();
        try {
          const after = await followOriginal(record, own.links, owner, source, await readSource());
          await this.refreshAfterWrite(session, record, owner?.link.pageId ?? source.pageId, after);
        } catch (error: unknown) {
          // The write already happened. Preserve the result and show any local problem with the mirror.
          await this.fail(error);
        }
        return result;
      } finally {
        await owner?.release();
      }
    });
  }

  async replacePlan(path: string, options: Pick<ReplaceOptions, "canDraw" | "changeAuthor">, session: Session): Promise<ReplacePlan> {
    return this.sending(session, async (record, own) => {
      const inside = await this.settled(record, own, path);
      const plan = await this.replacer(session, own).plan(inside, options);
      const fromRoot = (other: string): string => `${record.folder}/${other}`;
      return { ...plan, path, linkedFrom: plan.linkedFrom.map(fromRoot), filesUsedBy: plan.filesUsedBy.map(fromRoot) };
    });
  }

  async replace(path: string, approval: string, options: ReplaceOptions, session: Session): Promise<ReplaceResult> {
    return this.sending(session, async (record, own) => {
      const inside = await this.settled(record, own, path);
      const before = (await own.links.all())[inside]?.pageId ?? "";
      const result = await this.replacer(session, own).apply(inside, approval, options);
      const after = (await own.links.all())[inside]?.pageId ?? before;
      await this.refreshAfterWrite(session, record, before, after);
      return { ...result, path };
    });
  }

  private async refreshAfterWrite(session: Session, record: MirrorRecord, before: string, after: string): Promise<void> {
    const stale = new Map<string, string>();
    if (after !== before) {
      // The new page has the place of the old one. Confluence may still list the pages under it in the old place.
      for (const { id, parentId } of record.nodes) if (parentId === before) stale.set(id, before);
      await this.mirrors.update(this.store.root, remapMirror(record, before, after));
    }
    await this.refresh(session, stale);
  }

  async cancelPlan(path: string, session: Session): Promise<CancelPlan> {
    return this.sending(session, async (record, own) => ({ ...(await this.canceller(session, own).plan(await this.settled(record, own, path))), path }));
  }

  async cancelReplace(path: string, approval: string, session: Session): Promise<CancelResult> {
    return this.sending(session, async (record, own) => {
      const result = await this.canceller(session, own).apply(await this.settled(record, own, path), approval);
      await this.refresh(session);
      return { ...result, path };
    });
  }

  private canceller(session: Session, own: Own): ReplaceCanceller {
    return new ReplaceCanceller(session.client, session.person, session.site, own.links, this.publisher(session, own));
  }

  /** The path in the mirror, once a doc that was moved by hand has its page back. */
  private async settled(record: MirrorRecord, own: Own, path: string): Promise<string> {
    const inside = this.inside(record, path);
    const { strayed } = await readDocs(own.store, own.links, record);
    await keepStrays(own.links, strayed.filter(({ to }) => to === inside));
    return inside;
  }

  async plan(options: PushOptions, session: Session): Promise<PushPlan> {
    return this.sending(session, async (record, own) => {
      if (options.scope !== undefined) {
        await checkScope(session.client, record, options.scope, options.spaceId);
        await this.pull(session, undefined, options.scope);
      }
      const { steps, ...plan } = await this.pusher(session, own).plan({ onProgress: this.onProgress, ...options, spaceId: record.spaceId });
      return { ...plan, steps: steps.map((step) => toRoot(step, record)) };
    });
  }

  async push(approval: string, options: PushOptions, pictures: DrawnPictures, session: Session): Promise<PushResult> {
    return this.sending(session, async (record, own) => {
      const drawn = new Map([...pictures].map(([path, drawing]) => [this.inside(record, path), drawing]));
      for (const path of drawn.keys()) if (!selected(path, options.scope)) throw new StoreError("invalid", "A picture belongs to another folder.");
      const { done, failed } = await this.pusher(session, own).apply(approval, { onProgress: this.onProgress, ...options, spaceId: record.spaceId }, drawn);
      if (!done.length && !failed && options.scope !== undefined) return { done, failed };
      const docs = await readDocs(own.store, own.links, record);
      const places = new Places(record.nodes, docs, record.homeId);
      const movedPaths = new Set(done.filter(({ action }) => action === "move").map(({ path }) => path));
      const moved = new Map([...docs.linked].flatMap(([id, { path }]) => (movedPaths.has(path) ? [[id, places.parentOf(path)] as const] : [])));
      if (moved.size) await this.agree(record, moved);
      await this.refresh(session, new Map(record.nodes.flatMap(({ id, parentId }) => (moved.has(id) ? [[id, parentId]] : []))), options.scope);
      return { done: done.map((step) => toRoot(step, record)), failed: failed && toRoot(failed, record) };
    });
  }

  /** What was sent stays sent when this fails. The reason shows with the mirror, and the next sync tries again. */
  private async refresh(session: Session, stale?: ReadonlyMap<string, string>, scope?: string | null): Promise<void> {
    try {
      await this.pull(session, stale, scope);
    } catch (error: unknown) {
      await this.fail(error);
    }
  }

  /** Into the trash of the mirror, so a push knows which page the doc had. */
  async trash(path: string): Promise<string> {
    const record = await this.require();
    const own = await this.own(record);
    const inside = this.inside(record, path);
    const trashedTo = await own.store.trash(inside);
    await own.links.move(inside, trashedTo);
    return `${record.folder}/${trashedTo}`;
  }

  /** Lets a sync finish the page it is on. */
  async stop(): Promise<void> {
    this.isStopped = true;
    await this.syncing?.catch(() => undefined); // Whoever asked for it gets the error.
  }

  private assertRunning(): void {
    if (this.isStopped) throw new PublishError("busy", "Galley is closing.");
  }

  private async sending<T>(session: Session, work: (record: MirrorRecord, own: Own) => Promise<T>): Promise<T> {
    const check = (record: MirrorRecord): void => {
      assertSynced(record);
      assertAccount(record, { site: session.site, accountId: session.person.accountId });
    };
    check(await this.require());
    return this.exclusive(false, BUSY_WAIT_MS, async () => {
      const record = await this.require();
      check(record);
      return work(record, await this.own(record));
    });
  }

  private async exclusive<T>(isSync: boolean, waitMs: number, work: () => Promise<T>): Promise<T> {
    const release = await this.mirrors.claim(this.store.root, isSync, waitMs);
    if (!release) throw new PublishError("busy", "Another sync or push is still running. Try again when it is done.");
    if (isSync) this.onChange();
    try {
      return await work();
    } finally {
      this.onProgress(null);
      await release();
      this.onChange();
    }
  }

  private inside({ folder }: MirrorRecord, path: string): string {
    if (path.startsWith(`${folder}/`)) return path.slice(folder.length + 1);
    throw new PublishError("local-only", `"${path}" stays on this computer. Only docs in "${folder}" go to Confluence. Add it there first.`);
  }

  private async own({ folder }: MirrorRecord): Promise<Own> {
    const store = await this.store.within(folder);
    return { store, links: new PageLinks(store.root) };
  }

  private publisher({ client, person, site }: Session, { store, links }: Own): Publisher {
    return new Publisher(client, person, site, store, links);
  }

  private replacer(session: Session, own: Own): Replacer {
    return new Replacer(session.client, session.person, session.site, own.store, own.links, this.publisher(session, own));
  }

  private pusher(session: Session, own: Own): Pusher {
    return new Pusher(session.client, session.site, own.store, own.links, this.publisher(session, own));
  }

  private async require(): Promise<MirrorRecord> {
    const record = await this.record();
    if (!record) throw new PublishError("no-mirror", "This folder has no copy of your Confluence space yet.");
    return record;
  }
}

interface Own {
  store: DocStore;
  links: PageLinks;
}

function toRoot<T extends PushStep>(step: T, { folder }: MirrorRecord): T {
  return { ...step, path: `${folder}/${originOf(step.path)}` };
}

/** Beside a mirror the original is available only for an explicit action on this My docs copy. */
export async function importInto(store: DocStore, { client, site, person }: Session, page: string, options: ImportOptions): Promise<ImportedPage[]> {
  const above = await mirrorAbove(store.root);
  if (above && (store.root === above.folder || store.root.startsWith(`${above.folder}/`))) {
    throw new PublishError("mirrored", `"${above.record.folder}" is a copy of your Confluence space. Import into another folder.`);
  }
  const avoid = [...(above ? [above] : []), ...(await mirrorsBelow(store.root))].map((found) => posix.relative(store.root, found.folder));
  const links = new PageLinks(store.root, above ? "sources" : "ordinary");
  return new Importer(client, site, store, links, new ImportSources(client, person.accountId, !!above)).run(page, { ...options, avoid });
}

/** The mirror a file is in, with its path from the docs root. Null for a file that is in none. */
export async function mirrorOf(file: string): Promise<(FoundMirror & { path: string }) | null> {
  const found = await mirrorAbove(file);
  if (!found || !file.startsWith(`${found.folder}/`)) return null;
  return { ...found, path: file.slice(found.root.length + 1) };
}
