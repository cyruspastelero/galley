import { type FormerPage, moveFrom, moveLinks } from "./fresh-links.js";
import { basename, extname } from "node:path";
import { markerFor } from "../core/dialect.js";
import { type ImageSize, imageSize } from "../core/image-size.js";
import { hashText } from "../core/parse.js";
import type { Asset, Doc, Note } from "../core/types.js";
import { type DocStore, StoreError } from "../server/store.js";
import { addressesIn, hashFiles, pictureHash } from "./addresses.js";
import type { AdfNode, PlacedFile } from "./adf.js";
import { type ConfluenceClient, ConfluenceError, type Page, type Person } from "./client.js";
import { originalsForLink } from "./import-body.js";
import { assertMaySend, type MirrorRecord } from "./mirrors.js";
import { findParent, type PageLink, type PageLinks } from "./links.js";
import { type Originals, summarizeLosses } from "./originals.js";
import { replacesPage } from "./strays.js";
import { type Draft, draftPage, type Finished } from "./page-body.js";
import { adfToMarkdown } from "./to-markdown.js";

export { countUnlinked, NOT_A_PAGE_YET, toPageBody } from "./page-body.js";

/** A single source selected by the authenticated route. It cannot choose a different destination. */
export interface OriginalTarget {
  path: string;
  link: PageLink;
  key: string;
  files: ReadonlyMap<string, string>;
  verify: () => Promise<void>;
}

export interface PublishRequest {
  path: string;
  /** Needed the first time only. */
  spaceId: string | null;
  /** Null puts the page under the nearest published parent folder. Empty leaves the place to Confluence. */
  parentId: string | null;
  /** The existing page this doc should become. Null finds it by the doc's own link, then by title. */
  pageId: string | null;
  /** PNGs the app drew, by asset number: diagrams, and pictures Confluence cannot show. */
  pictures: ReadonlyMap<number, Uint8Array<ArrayBuffer>>;
  /** Hash of the text the reader approved. Null publishes whatever the file holds now. */
  baseHash: string | null;
  /** The `approval` of the error the reader agreed to. It covers one version of one page, so a later change asks again. */
  overwrite: string | null;
  /** A single-page comparison, reconstructed by the server from live data. */
  reviewed?: Reviewed;
}
export interface PublishResult {
  url: string;
  title: string;
  created: boolean;
  /** Who Confluence says created the page. */
  isAuthor: boolean;
  personName: string;
  notes: Note[];
}

export class PublishError extends Error {
  constructor(
    readonly code:
      | "needs-space"
      | "edited-in-confluence"
      | "changed-locally"
      | "would-lose-content"
      | "page-exists"
      | "page-taken"
      | "busy"
      | "plan-changed"
      | "cannot-format"
      | "wrong-site"
      | "wrong-account"
      | "wrong-space"
      | "source-changed"
      | "unsynced"
      | "local-only"
      | "new-page"
      | "no-mirror"
      | "nested"
      | "mirrored"
      | "not-connected"
      | "no-conflict"
      | "page-gone"
      | "parent-gone"
      | "cannot-replace"
      | "cannot-cancel"
      | "not-needed"
      | "damaged",
    message: string,
    readonly url = "",
    /** Set when the reader may agree. Send it back as `overwrite`. */
    readonly approval = "",
  ) {
    super(message);
    this.name = "PublishError";
  }
}

export const PICTURE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

/** The app draws diagrams and converts SVGs or unsupported images. Other pictures must come from disk. */
export function checkDrawings({ assets }: Doc, pictures: PublishRequest["pictures"]): void {
  if (!pictures.size) return;
  // The app draws all assets, including ones in unchanged blocks the draft can reuse.
  const allowed = new Set(assets.filter(({ kind, src }) => {
    if (kind === "diagram") return true;
    const extension = extname(pathOf(src)).toLowerCase();
    return extension === ".svg" || !PICTURE_TYPES[extension];
  }).map(({ index }) => index));
  for (const index of pictures.keys()) {
    if (!allowed.has(index)) throw new PublishError("plan-changed", "These drawings do not match the document. Review the pictures again.");
  }
}

interface Upload {
  name: string;
  type: string;
  content: Uint8Array<ArrayBuffer>;
}
type Picture = Upload & Pick<PlacedFile, "alt" | "size" | "isDiagram">;

/** A missing update target must never turn into a new page. */
interface Reviewed {
  page: Page | null;
  agreesToGuess: boolean;
  files: ReadonlyMap<string, string>;
}

function checkPage(review: Reviewed, link: PageLink | undefined, current: Page | null): void {
  const { page } = review;
  const matches = page === null
    ? !link && !current
    : current?.id === page.id && current.version === page.version && current.spaceId === page.spaceId &&
      current.parentId === page.parentId && current.authorId === page.authorId && current.title === page.title && link?.pageId === page.id;
  if (!matches) throw new PublishError("plan-changed", "This page changed or is no longer available. Review the changes again.");
}

function changedPicture(path: string): PublishError {
  return new PublishError("plan-changed", `The picture "${path}" changed. Review the changes again.`);
}

const sourceChanged = () => new PublishError("source-changed", "The original page changed or is no longer available. Check the source and try again.");

/** The app draws diagrams at twice their size, so they stay sharp. */
const DIAGRAM_SCALE = 2;
/** The name an import gives a diagram that Galley published earlier. */
const IMPORTED_DIAGRAM = /(?:^|\/)diagram-\d+-[^/]+\.png$/;

function sizeOnPage(content: Uint8Array, isDiagram: boolean): ImageSize | null {
  const size = imageSize(content);
  if (!size || !isDiagram) return size;
  return { width: Math.ceil(size.width / DIAGRAM_SCALE), height: Math.ceil(size.height / DIAGRAM_SCALE) };
}

/** Covers what the reader was told, so an edit that would lose more asks again. */
/** The site is in it, because two sites can have a page with the same number. */
export function approvalOf(site: string, page: Page | null, losses: string[] = []): string {
  return `${site}/${page ? `${page.id}@${page.version}` : "new"}${losses.length ? `-${hashText(losses.join("\n"))}` : ""}`;
}

const UNKNOWN_LINKS = { picture: () => null, link: (href: string) => href };

/** The page as it is now. The same version can hold more than Galley sent: ids Confluence added, or a new comment. */
export function refresh(originals: Originals, content: AdfNode[]): Originals {
  const known = originals.blocks.flatMap(({ nodes }) => nodes);
  if (known.length !== content.length || known.some(({ type }, index) => type !== content[index]?.type)) return originals;
  let next = 0;
  const blocks = originals.blocks.map((block) => {
    const nodes = content.slice(next, (next += block.nodes.length));
    if (JSON.stringify(nodes) === JSON.stringify(block.nodes)) return block;
    const { lost } = adfToMarkdown("", nodes, UNKNOWN_LINKS);
    return { ...block, nodes, lost: lost.includes("inline comments") && !block.lost.includes("inline comments") ? [...block.lost, "inline comments"] : block.lost };
  });
  return { ...originals, blocks };
}

function bodyOf({ content }: Finished): string {
  return JSON.stringify({ type: "doc", version: 1, content });
}

/** The text of a doc can still have addresses of a page it had before, and of the files there. */
function withoutFormer(finished: Finished, former: readonly FormerPage[], page: Page): Finished {
  const move = (nodes: AdfNode[]): AdfNode[] => former.reduce((moved, one) => moved.map((node) => moveLinks(node, moveFrom(one, page))), nodes);
  const blocks = finished.originals.blocks.map((block) => ({ ...block, nodes: move(block.nodes) }));
  return { ...finished, content: blocks.length ? blocks.flatMap(({ nodes }) => nodes) : move(finished.content), originals: { ...finished.originals, blocks } };
}

/** The file a picture in a doc is. Empty for a diagram. */
export function pathOf(src: string): string {
  return src ? decodeURIComponent(src.slice("/files/".length)) : "";
}

export class Publisher {
  private readonly running = new Set<string>();

  constructor(
    private readonly client: ConfluenceClient,
    private readonly person: Person,
    private readonly site: string,
    private readonly store: DocStore,
    private readonly links: PageLinks,
    readonly original?: OriginalTarget,
  ) {}

  async publish(request: PublishRequest): Promise<PublishResult> {
    return (await this.publishStep(request, request.reviewed)).result;
  }

  /** The page is kept by a push in case it has to fill in links after creating other pages. */
  async publishStep(request: PublishRequest, review?: Reviewed): Promise<{ result: PublishResult; page: Page }> {
    // Two clicks must not make two pages.
    if (this.running.has(request.path)) throw new PublishError("busy", "This doc is already being published.");
    this.running.add(request.path);
    try {
      const release = await this.links.claim(request.path);
      if (!release) throw new PublishError("busy", "Another Galley window or command is working on this page. Try again when it is done.");
      try {
        return await this.run(request, review);
      } finally {
        await release();
      }
    } finally {
      this.running.delete(request.path);
    }
  }

  /** Whether docs in this folder, or one of them, may go to Confluence. Returns the mirror they are in, if any. */
  async maySend(path: string | null): Promise<MirrorRecord | null> {
    if (!this.original) return assertMaySend(this.store.root, path, { site: this.site, accountId: this.person.accountId });
    const { link, key } = this.original;
    if (!key || !path || path !== this.original.path || !link.pageId || !link.spaceId || link.isGuess) throw sourceChanged();
    if (link.site !== this.site) throw new PublishError("wrong-site", `Connect to ${link.site} to change the original page.`);
    if (!link.source?.accountId || link.source.accountId !== this.person.accountId) {
      throw new PublishError("wrong-account", "Connect with the account that copied this page.");
    }
    const pending = link.replacement;
    if (pending && (!pending.from || pending.from === pending.to || (link.pageId !== pending.from && link.pageId !== pending.to))) throw sourceChanged();
    await this.original.verify();
    return null;
  }

  /** The route chose this record before we took the document claim. */
  assertOriginalLink(link: PageLink | undefined, expected = this.original?.link): void {
    if (!this.original && link?.source?.reviewOnly) {
      throw new PublishError("source-changed", "Open this copy in My docs to review changes to the original page.");
    }
    if (this.original && JSON.stringify(expected) !== JSON.stringify(link)) throw sourceChanged();
  }

  /** A replacement can have made progress since the route was entered. Check its latest saved step. */
  async verifyOriginal(expected?: PageLink): Promise<void> {
    if (!this.original) return;
    await this.original.verify();
    this.assertOriginalLink((await this.links.all())[this.original.path], expected);
  }

  assertOriginalPage(page: Page | null, id: string): void {
    if (this.original && (!page || !id || page.id !== id || page.spaceId !== this.original.link.spaceId)) throw sourceChanged();
  }

  /** A review belongs to this copy, including edits to pictures that leave the Markdown unchanged. */
  async originalReview(hash?: string): Promise<string> {
    if (!this.original) return "";
    const { path, key, link, files } = this.original;
    const docHash = hash ?? (await this.store.read(path)).hash;
    return hashText(JSON.stringify([path, key, link, docHash, [...files].sort()]));
  }

  private async checkUpdate(page: Page, doc: Doc, review?: Reviewed): Promise<void> {
    const current = await this.client.page(page.id);
    if (this.original) {
      this.assertOriginalPage(current, this.original.link.pageId);
      if (!current || current.version !== page.version || current.title !== page.title || current.parentId !== page.parentId || current.authorId !== page.authorId) throw sourceChanged();
      await this.verifyOriginal();
    } else if (review) {
      checkPage(review, (await this.links.all())[doc.path], current);
      await this.verifyReviewed(doc, review.files);
    }
  }

  /** Check again after remote reads. OriginalTarget.verify already covers the document and its pictures. */
  async verifyReviewed(doc: Doc, files?: ReadonlyMap<string, string>): Promise<void> {
    if (!files || this.original) return;
    const current = await this.store.read(doc.path);
    if (current.hash !== doc.hash) throw new PublishError("changed-locally", "This document changed. Review it again before sending.");
    await this.pictureHashes(current, files);
  }

  private async run(asked: PublishRequest, review?: Reviewed): Promise<{ result: PublishResult; page: Page }> {
    const mirror = await this.maySend(asked.path);
    const request = mirror ? await this.keepInSpace(asked, mirror) : asked;
    const doc = await this.store.read(request.path);
    if (request.baseHash !== null && request.baseHash !== doc.hash) {
      throw new PublishError("changed-locally", "This doc changed after you opened it. Read the new version, then publish.");
    }
    checkDrawings(doc, request.pictures);
    const all = await this.links.all();
    const linked = await this.findLinked(request, all[request.path]);
    if (review) checkPage(review, all[request.path], linked);
    if (mirror && linked && linked.spaceId !== mirror.spaceId) {
      throw new PublishError("wrong-space", `Its page is not in "${mirror.spaceName}", the space this folder copies.`, linked.url);
    }
    const files = this.original?.files ?? review?.files;
    const draft = await this.draft(doc, all[request.path] ?? null, linked, files);
    if (!draft.isFormatted) {
      throw new PublishError("cannot-format", "Galley could not format this doc, so nothing was published. Split it into smaller docs, or try again when the computer is less busy.");
    }
    const notes = [...draft.notes];
    const uploads = await this.collect(draft.assets, request.pictures, notes, files);
    const unsent = draft.losesPicture ? draft.assets.filter(({ index }) => !uploads.has(index)) : [];
    const guess = linked && all[request.path]?.isGuess && !review?.agreesToGuess ? [replacesPage(linked.title)] : [];
    const losses = [...guess, ...draft.losses, ...unsent.map((asset) => `${markerFor(asset)} cannot be sent. The page would show this name in place of a picture.`)];
    if (linked) this.assertAgreed(linked, all[request.path], losses, request.overwrite, await this.originalReview(doc.hash));
    const existing = linked ?? (await this.findUnlinked(request, doc, all, losses));
    if (mirror && existing && existing.spaceId !== mirror.spaceId) throw new PublishError("wrong-space", `That page is not in "${mirror.spaceName}", the space this folder copies.`, existing.url);
    // Every loss is asked about before anything is written. Afterwards is too late.
    if (existing === null && losses.length && request.overwrite !== approvalOf(this.site, null, losses)) {
      throw new PublishError("would-lose-content", summarizeLosses(losses).join("\n"), "", approvalOf(this.site, null, losses));
    }

    let page = existing;
    if (page === null) {
      const first = draft.finish(new Map());
      page = await this.create(request, draft.title, first, all);
      // Remembered at once, so a failure below cannot lead to a second page.
      await this.remember(doc, page, first, uploads.size === 0, draft.unlinked);
    }
    // Pictures need a page to belong to, so a new page is filled in with a second write.
    if (existing !== null || uploads.size > 0) {
      const before = page;
      const check = this.original || request.reviewed ? () => this.checkUpdate(before, doc, request.reviewed) : undefined;
      const files = await this.upload(page.id, uploads, notes, check);
      const missing = existing && [...uploads].find(([index]) => !files.has(index))?.[1];
      if (missing) throw new ConfluenceError(502, `Confluence did not list "${missing.name}" after the upload, so the page was not changed. Try again.`);
      const drawn = draft.finish(files);
      // Titles are unique in a space, and the page this one replaces may still have it.
      const { replacement } = all[request.path] ?? {};
      const title = replacement?.to === page.id ? replacement.temporary : draft.title;
      const finished = { ...drawn, originals: { ...drawn.originals, title: { ...drawn.originals.title, page: title } } };
      await check?.();
      page = await this.client.updatePage(page, { title, body: bodyOf(finished) });
      this.assertOriginalPage(page, before.id);
      if (this.original && page.version !== before.version + 1) throw sourceChanged();
      await this.remember(doc, page, finished, true, draft.unlinked);
    }
    const result = {
      url: page.url,
      title: draft.title,
      created: existing === null,
      isAuthor: page.authorId === this.person.accountId,
      personName: this.person.displayName,
      notes,
    };
    return { page, result };
  }

  private async keepInSpace(request: PublishRequest, { spaceId, spaceName, nodes }: MirrorRecord): Promise<PublishRequest> {
    const { parentId } = request;
    const isElsewhere =
      (request.spaceId !== null && request.spaceId !== spaceId) ||
      (parentId && !nodes.some(({ id }) => id === parentId) && (await this.client.page(parentId))?.spaceId !== spaceId);
    if (isElsewhere) throw new PublishError("wrong-space", `Docs in this folder only go to "${spaceName}".`);
    return { ...request, spaceId };
  }

  private async pictureHashes(doc: Doc, reviewed?: ReadonlyMap<string, string>): Promise<Map<string, string>> {
    const paths = doc.assets.flatMap(({ kind, src }) => (kind === "image" ? [pathOf(src)] : []));
    const pictures = await hashFiles(this.store, paths);
    if (reviewed) for (const path of paths) if (reviewed.get(path) !== pictures.get(path)) throw changedPicture(path);
    return pictures;
  }

  /** What publishing this doc would do to its page, or make when there is none. Reads from Confluence, but changes nothing. */
  async draft(doc: Doc, linked: PageLink | null, page: Page | null, reviewed?: ReadonlyMap<string, string>): Promise<Draft> {
    const all = await this.links.all();
    // A deleted file can leave a link behind, and its page may be deleted next.
    const pages = new Map((await this.store.list()).flatMap(({ path }) => (all[path]?.site === this.site ? [[path, all[path].url] as const] : [])));
    const known = linked ?? (await this.links.deletedPage(doc.path));
    const link = known?.site === this.site ? known : null;
    const saved = link ? await this.links.originals(link) : null;
    const isSamePage = page !== null && page.id === link?.pageId;
    let originals = saved;
    if (isSamePage && !saved && link.source) originals = await this.recoverBlocks(doc.path, page);
    if (isSamePage && saved && page.version === link.version) originals = await this.refreshed(saved, page);
    const pictures = await this.pictureHashes(doc, reviewed);
    const pageOf = (path: string): string | null => (all[path]?.site === this.site ? `${this.site}/${all[path].pageId}` : null);
    const drafted = draftPage({ doc, originals, isSamePage, pages, ...addressesIn(this.store.root, pageOf, pictures, originals?.targets) });
    const draft = isSamePage && link?.former?.length ? { ...drafted, finish: (files: Parameters<Draft["finish"]>[0]) => withoutFormer(drafted.finish(files), link.former ?? [], page) } : drafted;
    if (!isSamePage || (saved && (!link.source || link.hash))) return draft;
    // An older copy might never have contained a placeholder for a macro or picture.
    // Ask about missing blocks, but spare any that were recovered from the verified page.
    const missing = new Set(draft.removed);
    if (!saved) {
      const recovered = new Set(originals?.blocks.flatMap((block) => block.lost));
      for (const name of link.lost ?? []) if (!recovered.has(name)) missing.add(name);
    }
    if (!missing.size) return draft;
    return { ...draft, losses: [...draft.losses, `This page has parts that Galley could not import: ${[...missing].join(", ")}. Publishing will remove them from the page.`] };
  }

  private async recoverBlocks(path: string, page: Page): Promise<Originals> {
    const live = await this.client.body(page.id);
    if (live.page.version !== page.version || live.page.spaceId !== page.spaceId) throw sourceChanged();
    return originalsForLink(live, path, this.store.root, this.site).originals;
  }

  private async refreshed(originals: Originals, { id, version }: Page): Promise<Originals> {
    const { page, body } = await this.client.body(id);
    const content = (body as AdfNode | null)?.content;
    return page.version === version && Array.isArray(content) ? refresh(originals, content) : originals;
  }

  /** A page Galley did not make from this doc. Creating a second one would fail or leave two copies, so the reader decides. */
  private async findUnlinked(request: PublishRequest, doc: Doc, all: Record<string, PageLink>, losses: string[]): Promise<Page | null> {
    const page =
      request.pageId === null
        ? await this.client.pageByTitle(this.destination(request, all).spaceId, doc.title)
        : await this.client.page(request.pageId);
    if (!page) {
      if (request.pageId === null) return null;
      throw new ConfluenceError(404, "Confluence could not find that page, or your account cannot see it.");
    }
    const owner = await this.links.ownerOf(this.site, page.id, request.path);
    if (owner) {
      const advice = request.pageId === null ? "Give this doc another title." : "Choose another page.";
      throw new PublishError("page-taken", `The page "${page.title}" belongs to ${owner}. ${advice}`, page.url);
    }
    if (request.overwrite === approvalOf(this.site, page, losses)) return page;
    const rename = page.title === doc.title ? "" : ` and rename it to "${doc.title}"`;
    const message = `The page "${page.title}" is already in Confluence. Publishing will replace what is on it${rename}. Confluence keeps the old version in the page history.`;
    throw new PublishError("page-exists", [message, ...summarizeLosses(losses)].join("\n"), page.url, approvalOf(this.site, page, losses));
  }

  /** The page this doc is linked to. Null when it has none, it is gone, or the reader chose another one. */
  private async findLinked(request: PublishRequest, link: PageLink | undefined): Promise<Page | null> {
    this.assertOriginalLink(link);
    if (this.original) {
      if (!link || (request.pageId !== null && request.pageId !== link.pageId) ||
          (request.spaceId !== null && request.spaceId !== link.spaceId) || request.parentId !== null) throw sourceChanged();
      if (link.replacement) throw new PublishError("source-changed", "Finish or cancel the replacement before updating this page.");
    }
    if (!link || (request.pageId !== null && request.pageId !== link.pageId)) return null;
    if (link.site !== this.site) {
      throw new PublishError("wrong-site", `This doc was published to ${link.site}, but you are connected to ${this.site}.`, link.url);
    }
    const page = await this.client.page(link.pageId);
    this.assertOriginalPage(page, link.pageId);
    return page;
  }

  private assertAgreed(page: Page, link: PageLink | undefined, losses: string[], overwrite: string | null, original: string): void {
    const normal = approvalOf(this.site, page, losses);
    const approval = original ? hashText(JSON.stringify(["update-original", original, normal, page.parentId, page.authorId])) : normal;
    if (overwrite === approval) return;
    const isEdited = page.version !== link?.version;
    const reasons = [...(isEdited ? ["Someone edited this page in Confluence. Replacing it will discard those edits."] : []), ...summarizeLosses(losses)];
    if (reasons.length) throw new PublishError(isEdited ? "edited-in-confluence" : "would-lose-content", reasons.join("\n"), page.url, approval);
    if (original && overwrite) throw sourceChanged();
  }

  /** Sends the pictures of a draft to a page that exists, and builds the body with them. `prefix` keeps them apart from files that are there. */
  async finish(draft: Draft, pageId: string, pictures: PublishRequest["pictures"], notes: Note[], prefix: string, check: () => Promise<void>, reviewedFiles?: ReadonlyMap<string, string>): Promise<Finished> {
    const uploads = await this.collect(draft.assets, pictures, notes, this.original?.files ?? reviewedFiles);
    const named = new Map([...uploads].map(([index, upload]) => [index, { ...upload, name: prefix + upload.name }]));
    return draft.finish(await this.upload(pageId, named, notes, check));
  }

  private create(request: PublishRequest, title: string, finished: Finished, all: Record<string, PageLink>): Promise<Page> {
    const { spaceId, parentId } = this.destination(request, all);
    return this.client.createPage(spaceId, parentId, { title, body: bodyOf(finished) });
  }

  private destination(request: PublishRequest, all: Record<string, PageLink>): { spaceId: string; parentId: string | null } {
    const parent = findParent(request.path, all)?.link;
    const usable = parent?.site === this.site ? parent : undefined;
    const spaceId = request.spaceId ?? usable?.spaceId;
    if (!spaceId) throw new PublishError("needs-space", "Choose the space this page belongs in.");
    return { spaceId, parentId: request.parentId ?? (usable?.spaceId === spaceId ? usable.pageId : null) };
  }

  private async collect(assets: Asset[], drawn: PublishRequest["pictures"], notes: Note[], reviewed?: ReadonlyMap<string, string>): Promise<Map<number, Picture>> {
    const uploads = new Map<number, Picture>();
    for (const asset of assets) {
      const upload = await this.toUpload(asset, drawn.get(asset.index));
      if (reviewed && asset.kind === "image" && !drawn.has(asset.index)) {
        const path = pathOf(asset.src);
        const digest = upload && pictureHash(upload.content);
        if (PICTURE_TYPES[extname(path).toLowerCase()] && digest !== reviewed.get(path)) throw changedPicture(path);
      }
      const isDiagram = asset.kind === "diagram" || IMPORTED_DIAGRAM.test(asset.src);
      if (upload) uploads.set(asset.index, { ...upload, alt: asset.label, isDiagram, size: sizeOnPage(upload.content, isDiagram) });
      else notes.push({ level: "warning", message: `${markerFor(asset)} was not uploaded. Its marker shows where it belongs.`, line: 1 });
    }
    return uploads;
  }

  private async toUpload(asset: Asset, drawn: Uint8Array<ArrayBuffer> | undefined): Promise<Upload | null> {
    const path = pathOf(asset.src);
    const name = path ? `${asset.index}-${basename(path).replace(/["\\\p{Cc}]/gu, "-")}` : `diagram-${asset.index}`;
    if (drawn) return { name: `${name.replace(/\.[^.]+$/, "")}.png`, type: "image/png", content: drawn };
    const type = PICTURE_TYPES[extname(path).toLowerCase()];
    if (!type) return null;
    try {
      return { name, type, content: new Uint8Array(await this.store.readFile(path)) };
    } catch (error: unknown) {
      if (error instanceof StoreError) return null; // Missing or outside the folder; the reader gets a note.
      throw error;
    }
  }

  private async upload(pageId: string, uploads: Map<number, Picture>, notes: Note[], check?: () => Promise<void>): Promise<Map<number, PlacedFile>> {
    if (uploads.size === 0) return new Map();
    for (const { name, type, content } of uploads.values()) {
      await check?.();
      await this.client.upload(pageId, name, type, content);
    }
    const ids = await this.client.fileIds(pageId);
    const placed = new Map<number, PlacedFile>();
    for (const [index, { name, alt, size, isDiagram }] of uploads) {
      const fileId = ids.get(name);
      if (fileId) placed.set(index, { fileId, collection: `contentId-${pageId}`, alt, size, isDiagram });
      else notes.push({ level: "warning", message: `Confluence did not list "${name}" after the upload. Its marker shows where it belongs.`, line: 1 });
    }
    return placed;
  }

  private async remember(doc: Doc, page: Page, { lost, isWhole, originals }: Finished, isComplete: boolean, unlinked: number): Promise<void> {
    const link: PageLink = {
      pageId: page.id,
      spaceId: page.spaceId,
      site: this.site,
      url: page.url,
      version: page.version,
      hash: isComplete ? doc.hash : "",
      ...(lost.length ? { lost } : {}),
      ...(isWhole ? { isImported: true } : {}),
      ...(unlinked ? { unlinked } : {}),
    };
    if (!this.original) return this.links.set(doc.path, link, originals);
    const before = this.original.link;
    link.source = { ...before.source!, title: page.title };
    if (!await this.links.swap(doc.path, before, link, originals)) {
      throw new PublishError("source-changed", "Confluence updated the page, but the local copy changed. Check the page before trying again.", page.url);
    }
  }
}
