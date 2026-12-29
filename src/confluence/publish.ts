import { basename, extname } from "node:path";
import { confluence } from "../core/dialects/confluence.js";
import type { Dialect } from "../core/dialect.js";
import { markerFor } from "../core/dialect.js";
import { buildCopyWith } from "../core/document.js";
import { escapeHtml } from "../core/html.js";
import { type ImageSize, imageSize } from "../core/image-size.js";
import type { Asset, Doc, Note } from "../core/types.js";
import { type DocStore, StoreError } from "../server/store.js";
import { type AdfDoc, assetLink, htmlToAdf, type PlacedFile, placeAssets } from "./adf.js";
import { type ConfluenceClient, ConfluenceError, type Page, type Person } from "./client.js";
import { assertMaySend, type MirrorRecord } from "./mirrors.js";
import { findParent, type PageLink, type PageLinks } from "./links.js";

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
      | "unsynced"
      | "local-only"
      | "new-page"
      | "no-mirror"
      | "nested"
      | "no-conflict"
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

export const NOT_A_PAGE_YET = "is not a Confluence page yet";
export const PICTURE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

interface Upload {
  name: string;
  type: string;
  content: Uint8Array<ArrayBuffer>;
}
type Picture = Upload & Pick<PlacedFile, "alt" | "size" | "isDiagram">;

/** The app draws diagrams at twice their size, so they stay sharp. */
const DIAGRAM_SCALE = 2;
/** The name an import gives a diagram that Galley published earlier. */
const IMPORTED_DIAGRAM = /(?:^|\/)diagram-\d+-[^/]+\.png$/;

function sizeOnPage(content: Uint8Array, isDiagram: boolean): ImageSize | null {
  const size = imageSize(content);
  if (!size || !isDiagram) return size;
  return { width: Math.ceil(size.width / DIAGRAM_SCALE), height: Math.ceil(size.height / DIAGRAM_SCALE) };
}

function approvalOf(page: Page): string {
  return `${page.id}@${page.version}`;
}

/** Pictures are links to `assetLink(n)` until `placeAssets` swaps them for uploaded files. */
export function toPageBody(
  { path, markdown }: Pick<Doc, "path" | "markdown">,
  pageUrl: (path: string) => string | null,
): { adf: AdfDoc; isFormatted: boolean; assets: Asset[]; notes: Note[] } {
  const dialect: Dialect = {
    ...confluence,
    asset: (asset) => `<a href="${assetLink(asset.index)}">${escapeHtml(markerFor(asset))}</a>`,
    resolveLocal: pageUrl,
  };
  const { html, isFormatted, assets, notes } = buildCopyWith(path, markdown, dialect, { dropTitle: true });
  return { adf: htmlToAdf(html), isFormatted, assets, notes: notes.filter((note) => !note.message.startsWith("The first heading is left out")) };
}

/** Links to docs that are not pages. */
export function countUnlinked(doc: Pick<Doc, "path" | "markdown">, isPage: (path: string) => boolean): number {
  return toPageBody(doc, (path) => (isPage(path) ? "https://galley.invalid/" : null)).notes.filter(({ message }) => message.includes(NOT_A_PAGE_YET)).length;
}

export class Publisher {
  private readonly running = new Set<string>();

  constructor(
    private readonly client: ConfluenceClient,
    private readonly person: Person,
    private readonly site: string,
    private readonly store: DocStore,
    private readonly links: PageLinks,
  ) {}

  async publish(request: PublishRequest): Promise<PublishResult> {
    // Two clicks must not make two pages.
    if (this.running.has(request.path)) throw new PublishError("busy", "This doc is already being published.");
    this.running.add(request.path);
    try {
      return await this.run(request);
    } finally {
      this.running.delete(request.path);
    }
  }

  /** Whether docs in this folder, or one of them, may go to Confluence. Returns the mirror they are in, if any. */
  maySend(path: string | null): Promise<MirrorRecord | null> {
    return assertMaySend(this.store.root, path, { site: this.site, accountId: this.person.accountId });
  }

  private async run(asked: PublishRequest): Promise<PublishResult> {
    const mirror = await this.maySend(asked.path);
    const request = mirror ? await this.keepInSpace(asked, mirror) : asked;
    const doc = await this.store.read(request.path);
    if (request.baseHash !== null && request.baseHash !== doc.hash) {
      throw new PublishError("changed-locally", "This doc changed after you opened it. Read the new version, then publish.");
    }
    const all = await this.links.all();
    // A deleted file can leave a link behind, and its page may be deleted next.
    const pages = new Map((await this.store.list()).flatMap(({ path }) => (all[path]?.site === this.site ? [[path, all[path].url] as const] : [])));
    const existing = await this.findPage(request, doc, all);
    if (mirror && existing && existing.spaceId !== mirror.spaceId) {
      throw new PublishError("wrong-space", `Its page is not in "${mirror.spaceName}", the space this folder copies.`, existing.url);
    }
    const { adf, isFormatted, assets, notes } = toPageBody(doc, (path) => pages.get(path) ?? null);
    const unlinked = countUnlinked(doc, (path) => pages.has(path));
    if (!isFormatted) {
      throw new PublishError("cannot-format", "Galley could not format this doc, so nothing was published. Split it into smaller docs, or try again when the computer is less busy.");
    }
    const uploads = await this.collect(assets, request.pictures, notes);

    let page = existing;
    if (page === null) {
      page = await this.create(request, doc, adf, all);
      // Remembered at once, so a failure below cannot lead to a second page.
      await this.remember(doc, page, uploads.size === 0, unlinked);
    }
    // Pictures need a page to belong to, so a new page is filled in with a second write.
    if (existing !== null || uploads.size > 0) {
      const files = await this.upload(page.id, uploads, notes);
      page = await this.client.updatePage(page, { title: doc.title, body: JSON.stringify(placeAssets(adf, files)) });
      await this.remember(doc, page, true, unlinked);
    }
    return {
      url: page.url,
      title: doc.title,
      created: existing === null,
      isAuthor: page.authorId === this.person.accountId,
      personName: this.person.displayName,
      notes,
    };
  }

  private async keepInSpace(request: PublishRequest, { spaceId, spaceName, nodes }: MirrorRecord): Promise<PublishRequest> {
    const { parentId } = request;
    const isElsewhere =
      (request.spaceId !== null && request.spaceId !== spaceId) ||
      (parentId && !nodes.some(({ id }) => id === parentId) && (await this.client.page(parentId))?.spaceId !== spaceId);
    if (isElsewhere) throw new PublishError("wrong-space", `Docs in this folder only go to "${spaceName}".`);
    return { ...request, spaceId };
  }

  /** The page to update, or null to create one. */
  private async findPage(request: PublishRequest, doc: Doc, all: Record<string, PageLink>): Promise<Page | null> {
    const link = all[request.path];
    const linked = request.pageId === null || request.pageId === link?.pageId ? await this.findLinked(link, request.overwrite) : null;
    return linked ?? this.findUnlinked(request, doc, all);
  }

  /** A page Galley did not make from this doc. Creating a second one would fail or leave two copies, so the reader decides. */
  private async findUnlinked(request: PublishRequest, doc: Doc, all: Record<string, PageLink>): Promise<Page | null> {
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
    if (request.overwrite === approvalOf(page)) return page;
    const rename = page.title === doc.title ? "" : ` and rename it to "${doc.title}"`;
    const message = `The page "${page.title}" is already in Confluence. Publishing will replace what is on it${rename}. Confluence keeps the old version in the page history.`;
    throw new PublishError("page-exists", message, page.url, approvalOf(page));
  }

  private async findLinked(link: PageLink | undefined, overwrite: string | null): Promise<Page | null> {
    if (!link) return null;
    if (link.site !== this.site) {
      throw new PublishError("wrong-site", `This doc was published to ${link.site}, but you are connected to ${this.site}.`, link.url);
    }
    const page = await this.client.page(link.pageId);
    if (!page || overwrite === approvalOf(page)) return page;
    const isEdited = page.version !== link.version;
    const reasons = [
      ...(isEdited ? ["Someone edited this page in Confluence. Replacing it will discard those edits."] : []),
      ...(link.lost?.length ? [`This page has parts that Galley could not import: ${link.lost.join(", ")}. Publishing will remove them from the page.`] : []),
    ];
    if (reasons.length) throw new PublishError(isEdited ? "edited-in-confluence" : "would-lose-content", reasons.join(" "), page.url, approvalOf(page));
    return page;
  }

  private create(request: PublishRequest, doc: Doc, adf: AdfDoc, all: Record<string, PageLink>): Promise<Page> {
    const { spaceId, parentId } = this.destination(request, all);
    return this.client.createPage(spaceId, parentId, { title: doc.title, body: JSON.stringify(placeAssets(adf, new Map())) });
  }

  private destination(request: PublishRequest, all: Record<string, PageLink>): { spaceId: string; parentId: string | null } {
    const parent = findParent(request.path, all)?.link;
    const usable = parent?.site === this.site ? parent : undefined;
    const spaceId = request.spaceId ?? usable?.spaceId;
    if (!spaceId) throw new PublishError("needs-space", "Choose the space this page belongs in.");
    return { spaceId, parentId: request.parentId ?? (usable?.spaceId === spaceId ? usable.pageId : null) };
  }

  private async collect(assets: Asset[], drawn: PublishRequest["pictures"], notes: Note[]): Promise<Map<number, Picture>> {
    const uploads = new Map<number, Picture>();
    for (const asset of assets) {
      const upload = await this.toUpload(asset, drawn.get(asset.index));
      const isDiagram = asset.kind === "diagram" || IMPORTED_DIAGRAM.test(asset.src);
      if (upload) uploads.set(asset.index, { ...upload, alt: asset.label, isDiagram, size: sizeOnPage(upload.content, isDiagram) });
      else notes.push({ level: "warning", message: `${markerFor(asset)} was not uploaded. Its marker shows where it belongs.`, line: 1 });
    }
    return uploads;
  }

  private async toUpload(asset: Asset, drawn: Uint8Array<ArrayBuffer> | undefined): Promise<Upload | null> {
    const path = asset.src ? decodeURIComponent(asset.src.slice("/files/".length)) : "";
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

  private async upload(pageId: string, uploads: Map<number, Picture>, notes: Note[]): Promise<Map<number, PlacedFile>> {
    if (uploads.size === 0) return new Map();
    for (const { name, type, content } of uploads.values()) await this.client.upload(pageId, name, type, content);
    const ids = await this.client.fileIds(pageId);
    const placed = new Map<number, PlacedFile>();
    for (const [index, { name, alt, size, isDiagram }] of uploads) {
      const fileId = ids.get(name);
      if (fileId) placed.set(index, { fileId, collection: `contentId-${pageId}`, alt, size, isDiagram });
      else notes.push({ level: "warning", message: `Confluence did not list "${name}" after the upload. Its marker shows where it belongs.`, line: 1 });
    }
    return placed;
  }

  private remember(doc: Doc, page: Page, isComplete: boolean, unlinked: number): Promise<void> {
    return this.links.set(doc.path, {
      pageId: page.id,
      spaceId: page.spaceId,
      site: this.site,
      url: page.url,
      version: page.version,
      hash: isComplete ? doc.hash : "",
      ...(unlinked ? { unlinked } : {}),
    });
  }
}
