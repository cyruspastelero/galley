import { extname, join, posix, relative, sep } from "node:path";
import { markerFor } from "../core/dialect.js";
import { hashText } from "../core/parse.js";
import type { SyncProgress } from "../core/progress.js";
import type { Asset, Doc } from "../core/types.js";
import { type DocStore, StoreError } from "../server/store.js";
import { type ConfluenceClient, ConfluenceError, type Page } from "./client.js";
import type { PageLink, PageLinks } from "./links.js";
import { originOf, Places, readDocs } from "./mirror-docs.js";
import type { MirrorRecord } from "./mirrors.js";
import { changedPictures, hashFiles } from "./addresses.js";
import { checkScope, PushScope, selected } from "./push-scope.js";
import { findStrays, replacesPage } from "./strays.js";
import { summarizeLosses } from "./originals.js";
import { approvalOf, countUnlinked, NOT_A_PAGE_YET, pathOf, PICTURE_TYPES, PublishError, type Publisher, type PublishRequest, toPageBody } from "./publish.js";

export type PushAction = "create" | "update" | "move" | "delete" | "blocked";
export interface PushStep {
  action: PushAction;
  path: string;
  title: string;
  /** Empty for a page that does not exist yet. */
  url: string;
  /** For a new or moved page, what it goes under. For a blocked step, what is in the way. */
  detail: string;
  /** A blocked edit can be reviewed separately, while this doc still has this page. */
  reviewPageId?: string;
  /** What the page will not have, such as links to docs that are not pages. */
  notes: string[];
}
export interface PushPlan {
  /** Send it back to agree to exactly these steps. Any change here or in Confluence gives another one. */
  approval: string;
  /** The only site this plan is for. */
  site: string;
  steps: PushStep[];
  /** Docs of a mixed folder that belong to another site. Nothing happens to them. */
  leftOut: LeftOut[];
}
export interface LeftOut {
  path: string;
  title: string;
  site: string;
}
export interface PushResult {
  done: PushStep[];
  /** The step that stopped the push, and why. Nothing after it was done. */
  failed: (PushStep & { reason: string }) | null;
}
export type PushProgress = SyncProgress & { phase: "planning" | "applying" };
export interface PushOptions {
  /** Where new docs without a parent page go. Null uses the space most docs in the folder are in. */
  spaceId: string | null;
  /** False on the command line, which cannot draw diagrams. */
  canDraw: boolean;
  /** Bulk sync only. Null covers the personal space. A folder is relative to the mirror. */
  scope?: string | null;
  onProgress?: (progress: PushProgress) => void;
}
export type DrawnPictures = ReadonlyMap<string, PublishRequest["pictures"]>;

/** The index includes siblings, so a move across the selection can be recognized without opening every doc. */
interface Located {
  doc: Pick<Doc, "path" | "title" | "hash">;
  link: PageLink | null;
  /** The path the page was linked to, when the file was moved without Galley. */
  from: string | null;
  /** The page it replaces, when only the title and some text say that it is that page. */
  guessed: string | null;
}
interface Tracked extends Located {
  doc: Doc;
}
interface Work {
  step: PushStep;
  tracked: Tracked | null;
  page: Page | null;
  /** Where a new or moved page goes. */
  place: Place | null;
  /** The pictures and diagrams that have to be sent. */
  assets: Asset[];
  /** Resolves to what the page is missing. */
  run: (() => Promise<string[]>) | null;
}
/** The plan and the push both use this, so a page cannot end up anywhere the reader was not shown. */
interface Place {
  title: string;
  spaceId: string;
  /** The page it goes under. Null while that page has yet to be made from `parentPath`. */
  parentId: string | null;
  parentPath: string | null;
  isTop: boolean;
  /** True for a folder in Confluence. */
  isFolder?: true;
}
interface Context {
  /** Set when the folder copies a space: that space, and what its page tree was at the last sync. */
  mirror: { record: MirrorRecord; places: Places } | null;
  docs: ReadonlyMap<string, Located>;
  /** Pages whose doc is gone. */
  deleting: ReadonlySet<string>;
  spaceId: string | null;
  options: PushOptions;
  pictures: DrawnPictures;
  /** Checks the actual pictures against the plan, including after earlier writes. */
  files: ReadonlyMap<string, string>;
  /** Pages this push already wrote, for children and the second pass that fills in links. */
  sent: Map<string, Page>;
  scope: PushScope | null;
  ambiguous: ReadonlySet<string>;
  /** The page above the whole folder, when the folder is part of a bigger one. */
  above: { link: PageLink; title: string } | null;
  /** True even when none of the pages above it exist any more. */
  isNested: boolean;
  /** Docs that belong to another site, by path. */
  elsewhere: ReadonlyMap<string, LeftOut>;
  /** Pages of docs that are, or were, in this folder. */
  ownPages: ReadonlySet<string>;
  spaceOf: (id: string) => ReturnType<ConfluenceClient["space"]>;
}
interface Gone {
  path: string;
  link: PageLink;
  page: Page;
}

const AT_ONCE = 6;
const REVIEW_ONLY = "Folder pushes leave this original alone. Open its copy in My docs to review and send changes.";
const AMBIGUOUS = "More than one file or page matches this move. Keep a single matching file, or move the original with Galley.";
const ORDER: Record<PushAction, number> = { create: 0, move: 1, update: 2, delete: 3, blocked: 4 };

const linkNotes = (notes: string[]): string[] => notes.filter((note) => note.includes(NOT_A_PAGE_YET));

export async function inChunks<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += AT_ONCE) results.push(...(await Promise.all(items.slice(start, start + AT_ONCE).map(work))));
  return results;
}

function cannotShow({ kind, src }: Asset): boolean {
  return kind === "image" && src.startsWith("/files/") && !PICTURE_TYPES[extname(src).toLowerCase()];
}

function mostCommon(values: string[]): string | null {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort(([, a], [, b]) => b - a)[0]?.[0] ?? null;
}

/** Parents first, so a page never goes under one that is not there yet. Deleting goes the other way. */
function inOrder(a: Work, b: Work): number {
  const depth = ({ step }: Work): number => step.path.split("/").length;
  const index = ({ step }: Work): number => Number(posix.basename(step.path) === "index.md");
  const within = depth(a) - depth(b) || index(b) - index(a) || a.step.path.localeCompare(b.step.path);
  return ORDER[a.step.action] - ORDER[b.step.action] || (a.step.action === "delete" ? -within : within);
}

function blocked(work: Work, detail: string): Work {
  return { ...work, run: null, step: { ...work.step, action: "blocked", detail, notes: [] } };
}

/** Makes Confluence match the folder: new docs become pages, moved ones move, and pages of deleted docs go to the trash. */
export class Pusher {
  constructor(
    private readonly client: ConfluenceClient,
    private readonly site: string,
    private readonly store: DocStore,
    private readonly links: PageLinks,
    private readonly publisher: Publisher,
  ) {}

  async plan(options: PushOptions): Promise<PushPlan> {
    const { approval, work, leftOut } = await this.prepare(options, new Map());
    return { approval, site: this.site, steps: work.map(({ step }) => step), leftOut };
  }

  /** Stops at the first problem. Deleting comes last, so nothing is removed unless everything else worked. */
  async apply(approval: string, options: PushOptions, pictures: DrawnPictures = new Map()): Promise<PushResult> {
    const { approval: current, work, tracked } = await this.prepare(options, pictures);
    if (current !== approval) throw new PublishError("plan-changed", "Something changed after you saw the plan. Look at the new one, then push again.");
    const undrawn = work.find((item) => item.run && item.step.action !== "move" && item.tracked && this.lacksPicture(item.tracked.doc.path, item.assets, options, pictures));
    if (undrawn) return { done: [], failed: { ...undrawn.step, reason: "One of its diagrams or pictures could not be drawn, so nothing was sent. Open the doc to see which, then push again." } };
    const ready = work.filter((item) => item.run !== null);
    const blockedPaths = new Set(work.filter(({ run }) => !run).map(({ step }) => step.path));
    for (const { from, doc, link, guessed } of tracked) {
      if (from === null || !link || blockedPaths.has(doc.path)) continue;
      if (!(await this.links.moveIf(from, doc.path, link, !!guessed))) throw new PublishError("plan-changed", "A doc moved again. Review the changes before pushing.");
    }
    const report = (completed: number, path: string): void => options.onProgress?.({ phase: "applying", completed, total: ready.length, path });
    report(0, "");
    const done: PushStep[] = [];
    const waiting = new Map<number, Work>();
    const run = async (item: Work, index = done.length): Promise<PushResult["failed"]> => {
      try {
        const notes = (await item.run?.()) ?? [];
        const first = index === done.length;
        done[index] = { ...item.step, notes };
        if (first) report(done.length, item.step.path);
        if (linkNotes(notes).length > linkNotes(item.step.notes).length) waiting.set(index, item);
        return null;
      } catch (error: unknown) {
        const isExpected = error instanceof ConfluenceError || error instanceof PublishError || error instanceof StoreError;
        if (!isExpected) throw error;
        return { ...item.step, reason: error.message };
      }
    };
    const isDelete = ({ step }: Work): boolean => step.action === "delete";
    for (const item of ready.filter((other) => !isDelete(other))) {
      const failed = await run(item);
      if (failed) return { done, failed };
    }
    // Now that every doc has its page, the links between new ones can be filled in.
    for (const [index, item] of [...waiting]) {
      const failed = await run(item, index);
      if (failed) return { done, failed };
    }
    for (const item of ready.filter(isDelete)) {
      const failed = await run(item);
      if (failed) return { done, failed };
    }
    return { done, failed: null };
  }

  /** Without its picture, a page would get a marker in place of a diagram it may already show. */
  private lacksPicture(path: string, assets: Asset[], { canDraw }: PushOptions, pictures: DrawnPictures): boolean {
    return canDraw && assets.some((asset) => (asset.kind === "diagram" || cannotShow(asset)) && !pictures.get(path)?.has(asset.index));
  }

  private async prepare(options: PushOptions, pictures: DrawnPictures): Promise<{ approval: string; work: Work[]; tracked: Located[]; leftOut: LeftOut[] }> {
    const record = await this.publisher.maySend(null);
    if (options.scope !== undefined) await checkScope(this.client, record, options.scope, options.spaceId);
    const { tracked: all, gone, ambiguous } = await this.track(record, options.scope);
    const docs = new Map(all.map((item) => [item.doc.path, item]));
    // Everything in the copy of a space belongs to that space.
    const elsewhere = record ? new Map<string, LeftOut>() : await this.findElsewhere(all, docs);
    const tracked = all.filter(({ doc }) => selected(doc.path, options.scope) && !elsewhere.has(doc.path));
    const spaceId = record?.spaceId ?? options.spaceId ?? mostCommon(tracked.flatMap(({ link }) => (link?.site === this.site && !link.source?.reviewOnly ? [link.spaceId] : [])));
    const spaces = new Map<string, ReturnType<ConfluenceClient["space"]>>();
    const spaceOf: Context["spaceOf"] = (id) => {
      const space = spaces.get(id) ?? this.client.space(id);
      spaces.set(id, space);
      return space;
    };
    const ownPages = new Set([...tracked.flatMap(({ doc, link }) => (link && doc.path !== "index.md" ? [link.pageId] : [])), ...gone.map(({ page }) => page.id)]);
    const state = record && await readDocs(this.store, this.links, record);
    const mirror = record && state && { record, places: new Places(record.nodes, state, record.homeId) };
    const scope = mirror && state && options.scope !== undefined ? new PushScope(mirror.record, options.scope, state, mirror.places) : null;
    const above = record ? { above: null, isNested: false } : await this.findAbove();
    const deleting = new Set(gone.map(({ page }) => page.id));
    const context: Context = { deleting, mirror, docs, spaceId, options, pictures, ...above, ownPages, spaceOf, elsewhere, scope, ambiguous, sent: new Map(), files: new Map() };
    const total = tracked.length + gone.length;
    let completed = 0;
    const report = (path: string): void => options.onProgress?.({ phase: "planning", completed: path ? ++completed : 0, total, path });
    report("");
    const planned = (await inChunks(tracked, async (item) => {
      const doc = await this.store.read(item.doc.path);
      if (doc.hash !== item.doc.hash) throw new PublishError("plan-changed", "A doc changed while Galley was checking this folder. Review the changes again.");
      const actions = await this.planDoc({ ...item, doc }, context);
      report(item.doc.path);
      return actions;
    })).flat();
    const work = this.addNotes(this.blockUnder(planned.sort(inOrder), context), context);
    work.push(...(await this.planDeletes(gone, work, context, report)));
    work.sort(inOrder);
    const files = work.flatMap(({ run, tracked }) => (run ? tracked?.doc.assets ?? [] : [])).flatMap(({ kind, src }) => (kind === "image" ? [pathOf(src)] : []));
    context.files = await hashFiles(this.store, files);
    const leftOut = [...elsewhere.values()];
    const facts = [
      [this.site, leftOut],
      options.scope === undefined ? null : [this.store.root, record?.accountId, record?.spaceId, options.scope],
      work.map(({ step, tracked: item, page, place }) => [step, item?.doc.hash, item?.from, page?.id, page?.version, page?.parentId, place]),
      [...context.files],
    ];
    return { approval: hashText(JSON.stringify(facts)), work, tracked, leftOut };
  }

  /** Docs whose page, or nearest page above, is on another site. Also when their file was moved without Galley. */
  private async findElsewhere(tracked: readonly Located[], docs: Context["docs"]): Promise<Map<string, LeftOut>> {
    const others = Object.entries(await this.links.all()).filter(([path, link]) => link.site !== this.site && !docs.has(path));
    // That site is not asked, so the title is the one its page had when Galley last saw it.
    const missing = await inChunks(others, async ([path, link]) => ({ path, link, title: (await this.links.originals(link))?.title.doc }));
    const unlinked = tracked.filter(({ link }) => !link).map(({ doc }) => doc);
    const { strays } = await findStrays(this.store, this.links, unlinked, missing);
    const moved = new Map(strays.map(({ to, link }) => [to, link.site]));
    const siteOf = (item: Located): string | null => {
      for (let next: Located | null = item; next; next = parentOf(next.doc.path, docs)) {
        const site = next.link?.site ?? moved.get(next.doc.path);
        if (site) return site;
      }
      return null;
    };
    return new Map(
      tracked.flatMap((item) => {
        const { path, title } = item.doc;
        const site = siteOf(item);
        return site && site !== this.site ? [[path, { path, title, site }] as const] : [];
      }),
    );
  }

  /** A page cannot go under one that this push will not make. */
  private blockUnder(work: Work[], { docs, elsewhere }: Context): Work[] {
    const without = new Set(work.filter(({ step, tracked, page }) => step.action === "blocked" && !(tracked?.link && page)).map(({ step }) => step.path));
    return work.map((item) => {
      const { action, path } = item.step;
      const parent = action === "create" || action === "move" ? docs.get(item.place?.parentPath ?? "") : undefined;
      const other = parent && elsewhere.get(parent.doc.path);
      if (other) return blocked(item, `It goes under "${other.title}", which belongs to ${other.site}.`);
      if (!parent || !without.has(parent.doc.path)) return item;
      if (action === "create") without.add(path);
      return blocked(item, `It goes under "${parent.doc.title}", which has no page to put it under.`);
    });
  }

  /** Says what each page will be missing. Links to docs that become pages in the same push are fine. */
  private addNotes(work: Work[], { docs, options }: Context): Work[] {
    const creating = new Set(work.filter(({ step }) => step.action === "create").map(({ step }) => step.path));
    const isPage = (path: string): boolean => creating.has(path) || docs.get(path)?.link?.site === this.site;
    return work.map((item) => {
      if (!item.tracked || (item.step.action !== "create" && item.step.action !== "update")) return item;
      const { notes } = toPageBody(item.tracked.doc, (path) => (isPage(path) ? "https://galley.invalid/" : null));
      const links = [...(item.tracked.guessed ? [item.tracked.guessed] : []), ...linkNotes(notes.map(({ message }) => message))];
      const pictures = options.canDraw ? [] : item.assets.filter(cannotShow);
      return { ...item, step: { ...item.step, notes: [...item.step.notes, ...links, ...pictures.map((asset) => `${markerFor(asset)} is a kind of picture Confluence cannot show. The app can convert it.`)] } };
    });
  }

  private async findAbove(): Promise<Pick<Context, "above" | "isNested">> {
    const links = (await this.links.above(this.site)).filter((link) => !link.source?.reviewOnly);
    for (const link of links) {
      const page = await this.client.page(link.pageId);
      if (page) return { above: { link, title: page.title }, isNested: true };
    }
    return { above: null, isNested: links.length > 0 };
  }

  /** `homeSpaceId` is the space whose home page it goes under when there is no doc above it. */
  private async placeOf(path: string, { mirror, docs, above, spaceId, spaceOf }: Context, homeSpaceId: string | null): Promise<Place> {
    const folder = mirror?.places.folder(mirror.places.parentOf(path));
    if (mirror && folder) return { title: folder.kind === "folder" ? `the folder ${folder.title}` : folder.title, spaceId: mirror.record.spaceId, parentId: folder.id, parentPath: null, isTop: false, ...(folder.kind === "folder" ? { isFolder: true } : {}) };
    const parent = parentOf(path, docs);
    if (parent) {
      let linked: Located | null = parent;
      while (linked && linked.link?.site !== this.site) linked = parentOf(linked.doc.path, docs);
      const parentSpace = linked?.link?.spaceId ?? above?.link.spaceId ?? spaceId;
      if (!parentSpace) throw needsSpace();
      return { title: parent.doc.title, spaceId: parentSpace, parentId: parent.link?.pageId ?? null, parentPath: parent.doc.path, isTop: false };
    }
    if (above && !homeSpaceId) return { title: above.title, spaceId: above.link.spaceId, parentId: above.link.pageId, parentPath: null, isTop: false };
    const home = homeSpaceId ?? spaceId;
    if (!home) throw needsSpace();
    const { name, homePageId } = await spaceOf(home);
    return { title: `the home page of ${name}`, spaceId: home, parentId: homePageId, parentPath: null, isTop: true };
  }

  private async parentIdOf({ parentId, parentPath, title, spaceId, isFolder }: Place, { sent, scope, options, mirror }: Context): Promise<string | null> {
    const expected = parentId ?? (parentPath && sent.get(parentPath)?.id);
    const changed = () => new PublishError("plan-changed", `The parent "${title}" changed or went away. Review the changes again.`);
    if (parentPath !== null) {
      const link = (await this.links.all())[parentPath];
      if (!expected || link?.pageId !== expected || link.site !== this.site || link.spaceId !== spaceId || await this.store.isGone(parentPath)) throw changed();
    }
    if (!expected) return null;
    // An added document's destination can sit just outside its own review.
    // Check the destination itself even when none of its siblings are being sent.
    const above = scope && !(parentPath && sent.has(parentPath)) ? mirror?.places.baseOf(expected) : undefined;
    if (isFolder) {
      const folder = await this.client.container("folder", expected, spaceId);
      if (!folder || (above !== undefined && above !== folder.parentId)) throw changed();
    } else {
      const page = await this.client.page(expected);
      if (page?.id !== expected || page.spaceId !== spaceId || (above !== undefined && above !== (page.parentId ?? ""))) throw changed();
      if (parentPath && !sent.has(parentPath) && selected(parentPath, options.scope) && await scope?.locationProblem(this.client, page)) throw changed();
    }
    return expected;
  }

  /** Pairs docs with their pages, also those moved without Galley. */
  private async track(mirror: MirrorRecord | null, scope?: string | null): Promise<{ tracked: Located[]; gone: Gone[]; ambiguous: Set<string> }> {
    const links = await this.links.all();
    const docs = await this.store.listHashed();
    const paths = new Set(docs.map(({ path }) => path));
    const inScope = (path: string, link: PageLink): boolean => selected(path, scope) && link.site === this.site && (!mirror || link.spaceId === mirror.spaceId);
    const absent = Object.entries(links).filter(([path]) => !paths.has(path));
    const missing = absent.filter(([path, link]) => inScope(path, link));
    const found = await inChunks(missing, async ([path, link]): Promise<Gone | null> => {
      if (await this.links.ownerOf(this.site, link.pageId, path)) return null; // Another doc has this page now.
      const page = await this.client.page(link.pageId);
      return page && (!mirror || page.spaceId === mirror.spaceId) ? { path, link, page } : null;
    });
    // A page can be left behind by more than one file.
    const left = found.filter((item) => item !== null).filter((item, index, all) => all.findIndex(({ page }) => page.id === item.page.id) === index);
    const unlinked = docs.filter(({ path }) => !links[path]);
    // An outside page can be the source of a rename into this folder. Detect that without asking another site for it.
    const outside = scope === undefined ? [] : await inChunks(absent.filter(([path, link]) => !inScope(path, link)), async ([path, link]) => ({
      path, link, title: (await this.links.originals(link))?.title.doc,
    }));
    const { strays, gone, ambiguous } = await findStrays(this.store, this.links, unlinked, [...left.map((item) => ({ ...item, title: item.page.title })), ...outside]);
    const titles = new Map(left.map(({ page }) => [page.id, page.title]));
    const tracked = docs.map((doc): Located => {
      const stray = strays.find(({ to }) => to === doc.path);
      const link = stray?.link ?? links[doc.path] ?? null;
      const isGuess = stray?.isGuess ?? link?.isGuess ?? false;
      return { doc, link, from: stray?.from ?? null, guessed: isGuess && link ? replacesPage(titles.get(link.pageId) ?? doc.title) : null };
    });
    const stillGone = new Set(gone.map(({ path }) => path));
    return { tracked, gone: left.filter(({ path }) => stillGone.has(path)), ambiguous };
  }

  /** A separate comparison rechecks the page. A move, a guess or a title match cannot choose it. */
  private async forReview(work: Work, detail: string, { ambiguous, mirror }: Context): Promise<Work> {
    const item = blocked(work, detail);
    const { tracked, page } = work;
    const link = tracked?.link;
    if (!tracked || !link?.pageId || !link.spaceId || link.site !== this.site || link.replacement || link.isGuess || tracked.from || tracked.guessed) return item;
    if (page && (page.id !== link.pageId || page.spaceId !== link.spaceId)) return item;
    if (mirror && (link.spaceId !== mirror.record.spaceId || link.source?.reviewOnly)) return item;
    if (ambiguous.has(tracked.doc.path) || await this.store.isLink(tracked.doc.path)) return item;
    return { ...item, step: { ...item.step, reviewPageId: link.pageId } };
  }

  private async planDoc(tracked: Tracked, context: Context): Promise<Work[]> {
    const { doc, link } = tracked;
    const work: Work = { step: { action: "blocked", path: doc.path, title: doc.title, url: link?.url ?? "", detail: "", notes: [] }, tracked, page: null, place: null, assets: doc.assets, run: null };
    if (link?.source?.reviewOnly) {
      if (link.source.folder && !tracked.from && !link.replacement && doc.hash === link.hash &&
          (link.hasPictures === false || !await changedPictures(this.store, await this.links.originals(link)))) return [];
      return [await this.forReview(work, REVIEW_ONLY, context)];
    }
    if (context.ambiguous.has(doc.path)) return [blocked(work, AMBIGUOUS)];
    if (context.scope && await this.store.isLink(doc.path)) return [blocked(work, "This file is a link to another doc. Use the original doc instead.")];
    const problem = link && context.scope?.problem(link, tracked.from);
    if (problem && link) {
      // A scoped pull already found the conflict. Missing pages and moves need a different decision.
      const record = context.mirror?.record;
      const edited = record?.conflicts.some(({ pageId, reason, isMoved }) => pageId === link.pageId && reason === problem && !isMoved)
        && record.nodes.some(({ id, kind, version }) => id === link.pageId && kind === "page" && version > link.version);
      return [edited ? await this.forReview(work, problem, context) : blocked(work, problem)];
    }
    if (!link) return this.planCreate(work, doc, context);
    if (link.site === this.site) return this.planChange(work, tracked, link, context);
    return [blocked(work, `It is a page on ${link.site}, but you are connected to ${this.site}.`)];
  }

  private async planCreate(work: Work, doc: Doc, context: Context): Promise<Work[]> {
    const place = await this.placeOf(doc.path, context, null);
    if (context.mirror && place.spaceId !== context.mirror.record.spaceId) return [blocked(work, "Its parent belongs to another space.")];
    if (place.parentPath && !place.parentId && !selected(place.parentPath, context.options.scope)) return [blocked(work, "Create its parent first, or review the whole personal space.")];
    const same = await this.client.pageByTitle(place.spaceId, doc.title);
    if (same) {
      const detail = context.deleting.has(same.id)
        ? "A page with this title is still in Confluence, and its doc is gone. Once that page is deleted, push again to make this one, or give this doc another title."
        : "A page with this title is already in Confluence. Import that page, or give this doc another title.";
      return [blocked({ ...work, page: same, step: { ...work.step, url: same.url } }, detail)];
    }
    // Only a placeholder or a deleted page can lose something on a new page. Looking reads every doc, so the others are spared.
    const isPutBack = await this.links.deletedPage(doc.path) !== null;
    const losses = isPutBack || /\{kept:/i.test(doc.markdown) ? (await this.publisher.draft(doc, null, null)).losses : [];
    const problem = losses.length && !isPutBack ? askAlone(losses) : this.problemWith(doc, doc.assets, context);
    if (problem) return [blocked(work, problem)];
    // The old page is already gone, so there is nothing to keep by waiting. The plan names what the new one lacks.
    const agreed = losses.length ? approvalOf(this.site, null, losses) : null;
    return [{ ...work, place, step: { ...work.step, action: "create", detail: place.title, notes: summarizeLosses(losses) }, run: () => this.create(doc, context, place, agreed) }];
  }

  private async planChange(base: Work, tracked: Tracked, link: PageLink, context: Context): Promise<Work[]> {
    const { doc } = tracked;
    const canLinkMore = link.unlinked !== undefined && countUnlinked(doc, (path) => context.docs.get(path)?.link?.site === this.site) < link.unlinked;
    const edited = doc.hash !== link.hash || canLinkMore || (link.hasPictures !== false && await changedPictures(this.store, await this.links.originals(link)));
    // Bulk review already refreshed the page tree. Only fetch pages we might change.
    const places = context.mirror?.places;
    const parent = places?.baseOf(link.pageId);
    if (context.scope && !edited && places && parent !== undefined && (places.isHome(link.pageId) || !places.isMove(parent, places.parentOf(doc.path)))) return [];
    const page = await this.client.page(link.pageId);
    if (!page) return [blocked(base, context.mirror
      ? "Its page was deleted in Confluence. Sync, then choose whether to put it back or delete the doc too."
      : "Its page was deleted in Confluence. Publish the doc to make the page again, or delete the file.")];
    if (context.mirror && page.spaceId !== context.mirror.record.spaceId) return [blocked(base, `Its page is not in "${context.mirror.record.spaceName}", the space this folder copies.`)];
    const work = { ...base, page };
    const result: Work[] = [];
    const place = await this.newPlace(doc, link, page, context);
    if (place) {
      const problem = await context.scope?.moveProblem(this.client, page, place.parentPath, place.parentId);
      if (problem) return [blocked(work, problem)];
      const step: PushStep = { ...work.step, action: "move", detail: place.title };
      result.push(
        place.isTop && !place.parentId
          ? blocked(work, "It would go to the top of the space, but the space has no home page. Move it in Confluence.")
          : place.isFolder
          ? blocked(work, `It would go into ${place.title}, and only Confluence itself can move a page into a folder. Move it there.`)
          : place.spaceId === page.spaceId
          ? { ...work, place, step, run: () => this.move(doc, page, place, context) }
          : blocked(work, `It would go under "${place.title}", which is in another space. Move it in Confluence.`),
      );
    }
    if (!edited) return result;
    const elsewhere = await context.scope?.locationProblem(this.client, page);
    if (elsewhere) return [blocked(work, elsewhere)];
    // A guess is confirmed by a successful update. A blocked update cannot authorize the move on its own.
    const independent = tracked.guessed ? [] : result;
    if (page.version !== link.version) return [...independent, await this.forReview(work, "Someone edited this page in Confluence. Publish this doc by itself to decide which version to keep.", context)];
    const { losses, removed, assets } = await this.publisher.draft(doc, link, page);
    if (losses.length) return [...independent, await this.forReview(work, askAlone(losses), context)];
    const problem = this.problemWith(doc, assets, context);
    if (problem) return [...independent, blocked(work, problem)];
    const step: PushStep = { ...work.step, action: "update", notes: removed.length ? [`Takes off the page: ${removed.join(", ")}.`] : [] };
    return [...result, { ...work, assets, step, run: () => this.publish(doc, context, link.spaceId, null, page) }];
  }

  private problemWith(doc: Doc, assets: Asset[], { options }: Context): string {
    const missing = doc.notes.find(({ message }) => message.endsWith("is missing from this folder."));
    if (missing) return `${missing.message} Put it back, or move docs with "galley move", which keeps their pictures.`;
    return assets.some(({ kind }) => kind === "diagram") && !options.canDraw ? "It has a diagram, which only the app can draw. Push from the app." : "";
  }

  /** Where the page should go now, when its doc has another parent than the last time both matched. */
  private async newPlace(doc: Doc, link: PageLink, page: Page, context: Context): Promise<Place | null> {
    const { mirror, docs, isNested, ownPages, spaceOf } = context;
    const base = mirror?.places.baseOf(page.id);
    if (mirror && base !== undefined) {
      if (mirror.places.isHome(page.id) || !mirror.places.isMove(base, mirror.places.parentOf(doc.path))) return null;
      const target = await this.placeOf(doc.path, context, null);
      return target.parentId !== null && target.parentId === page.parentId ? null : target;
    }
    if (link.under === undefined || page.id === (await spaceOf(page.spaceId)).homePageId) return null;
    const parent = parentOf(doc.path, docs);
    if (!parent) {
      // A page above this folder cannot be told from a deleted one here, so only a doc that left a page in this folder has moved.
      if (link.under === "" || link.under === docs.get("index.md")?.link?.pageId || (isNested && !ownPages.has(link.under))) return null;
    } else if (link.under === "" && !this.wasSeenBeside(link, parent)) return null;
    const place = await this.placeOf(doc.path, context, parent || isNested ? null : page.spaceId);
    return place.parentId !== null && (place.parentId === link.under || place.parentId === page.parentId) ? null : place;
  }

  /** Whether "no doc above it" was noted from a folder that has this parent in it. If not, the parent may always have been there. */
  private wasSeenBeside({ seenFrom }: PageLink, parent: Located): boolean {
    if (seenFrom === undefined || seenFrom === this.store.root) return true;
    const inside = relative(seenFrom, join(this.store.root, parent.doc.path)).split(sep);
    return inside[0] !== ".." && inside.join("/") !== "index.md";
  }

  private async create(doc: Doc, context: Context, place: Place, agreed: string | null): Promise<string[]> {
    const parentId = await this.parentIdOf(place, context);
    const notes = await this.publish(doc, context, place.spaceId, parentId ?? "", null, agreed);
    await this.links.placeUnder(doc.path, place.isTop ? "" : (parentId ?? ""));
    return notes;
  }

  private async publish(doc: Doc, { pictures, sent, files, docs, scope }: Context, spaceId: string, parentId: string | null, planned: Page | null, agreed: string | null = null): Promise<string[]> {
    const problem = planned && await scope?.locationProblem(this.client, sent.get(doc.path) ?? planned);
    if (problem) throw new PublishError("plan-changed", problem);
    const { result, page } = await this.publisher.publishStep({
      path: doc.path,
      spaceId,
      parentId,
      pageId: null,
      baseHash: doc.hash,
      pictures: pictures.get(doc.path) ?? new Map(),
      // Agreed for the new page only. A second pass that fills in links has nothing left to lose.
      overwrite: sent.has(doc.path) ? null : agreed,
    }, { page: sent.get(doc.path) ?? planned, agreesToGuess: Boolean(docs.get(doc.path)?.guessed), files });
    sent.set(doc.path, page);
    return result.notes.map(({ message }) => message).filter((message) => /is not a Confluence page yet|was not uploaded|did not list/.test(message));
  }

  /** Leaves the version alone. Moving does not change it, so a new one is somebody's edit and must still be noticed. */
  private async move(doc: Doc, page: Page, place: Place, context: Context): Promise<string[]> {
    const { sent, scope } = context;
    const target = await this.parentIdOf(place, context);
    if (!target) throw new PublishError("plan-changed", `"${place.title}" has no page to move this one under.`, page.url);
    const problem = await scope?.moveProblem(this.client, page, place.parentPath, target);
    if (problem) throw new PublishError("plan-changed", problem, page.url);
    const current = await this.client.page(page.id);
    const link = (await this.links.all())[doc.path];
    if (current?.id !== page.id || current.spaceId !== page.spaceId || current.parentId !== page.parentId || current.version !== page.version ||
        link?.site !== this.site || link.pageId !== page.id || link.source?.reviewOnly || (await this.store.read(doc.path)).hash !== doc.hash) {
      throw new PublishError("plan-changed", "The doc or its page changed during the push. Review the changes again.", page.url);
    }
    await this.client.movePage(page.id, target);
    sent.set(doc.path, { ...page, parentId: target });
    await this.links.placeUnder(doc.path, place.isTop ? "" : target);
    return [];
  }

  private async planDeletes(gone: Gone[], work: Work[], { spaceOf, ambiguous, scope, docs }: Context, report: (path: string) => void): Promise<Work[]> {
    const moving = work.filter(({ step }) => step.action === "move").map(({ page }) => page?.id ?? "");
    const checked = await inChunks(gone, async (item) => {
      if (item.link.source?.reviewOnly) return { ...item, children: [], problem: REVIEW_ONLY };
      const children = await this.client.children("pages", item.page.id);
      const problem = (ambiguous.has(item.path) && AMBIGUOUS) || scope?.problem(item.link, null) || await scope?.locationProblem(this.client, item.page) ||
        (item.page.version !== item.link.version
          ? "Its doc is gone, but someone edited this page in Confluence. Delete it there if you no longer need it."
          : item.page.id === (await spaceOf(item.page.spaceId)).homePageId
            ? "Its doc is gone, but this is the home page of the space, so it stays."
            : await this.whyKept(item.page));
      report(originOf(item.path));
      return { ...item, children, problem };
    });
    // A page that stays keeps the pages above it, so look again until nothing changes.
    let leaving = new Set<string>();
    for (let isSettled = false; !isSettled; ) {
      leaving = new Set([...moving, ...checked.filter(({ problem }) => !problem).map(({ page }) => page.id)]);
      isSettled = true;
      for (const item of checked.filter(({ problem }) => !problem)) {
        const staying = item.children.filter(({ id }) => !leaving.has(id));
        if (staying.length === 0) continue;
        item.problem = `Its doc is gone, but these pages are still under it: ${staying.map(({ title }) => title).join(", ")}.`;
        isSettled = false;
      }
    }
    return checked.map(({ path, page, link, problem }): Work => {
      const item: Work = { step: { action: "delete", path: originOf(path), title: page.title, url: page.url, detail: "", notes: [] }, tracked: null, page, place: null, assets: [], run: null };
      const replacement = docs.get(originOf(path))?.doc.hash;
      return problem ? blocked(item, problem) : { ...item, run: () => this.trash(path, page, link, leaving, replacement) };
    });
  }

  private async whyKept(page: Page): Promise<string> {
    const reason = await this.client.whyNotDelete(page);
    return reason && `Its doc is gone, but the page stays. ${reason} Delete it in Confluence if you no longer need it.`;
  }

  /** `leaving` are pages the push has moved or deleted. */
  private async trash(path: string, page: Page, link: PageLink, leaving: ReadonlySet<string>, replacement: string | undefined): Promise<string[]> {
    const beforeDelete = async (currentPage: Page): Promise<void> => {
      if (currentPage.parentId !== page.parentId || currentPage.spaceId !== page.spaceId) {
        throw new PublishError("plan-changed", "The page moved during the push, so it was not deleted.", page.url);
      }
      const current = (await this.links.all())[path];
      // A new doc can already have occupied the old name of a file in the trash when the plan was shown.
      const original = originOf(path);
      const unchanged = replacement === undefined ? await this.store.isGone(original) : (await this.store.read(original)).hash === replacement;
      if (!unchanged || JSON.stringify(current) !== JSON.stringify(link) || await this.links.ownerOf(this.site, page.id, path)) {
        throw new PublishError("plan-changed", "The file came back or this page has another doc now. Review the changes again.", page.url);
      }
    };
    await this.client.trashPage(page, leaving, { beforeDelete });
    await this.links.remove(path, link);
    return [];
  }
}

function askAlone(losses: string[]): string {
  return `${summarizeLosses(losses).join(" ")} Publish this doc by itself to decide.`;
}

function needsSpace(): PublishError {
  return new PublishError("needs-space", "Choose the space these pages belong in.");
}

/** The nearest doc above this one, whether or not it is a page yet. */
function parentOf(path: string, docs: Context["docs"]): Located | null {
  for (let folder = posix.dirname(path); folder !== "."; folder = posix.dirname(folder)) {
    for (const candidate of [`${folder}.md`, `${folder}/index.md`]) {
      const parent = candidate === path ? undefined : docs.get(candidate);
      if (parent) return parent;
    }
  }
  return null;
}
