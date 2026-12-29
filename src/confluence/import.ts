import { join, posix } from "node:path";
import { encodePath } from "../core/html.js";
import type { SyncProgress } from "../core/progress.js";
import type { Doc } from "../core/types.js";
import { type DocStore, foldCase, isDocPath, StoreError } from "../server/store.js";
import type { AdfNode } from "./adf.js";
import { type ConfluenceClient, ConfluenceError, type Page } from "./client.js";
import { changedPictures, pictureHash } from "./addresses.js";
import { type SavedDiagram, saveDiagrams } from "./drawio.js";
import { type Converted, convertPage, pageIdIn, type Pictures, type Source } from "./import-body.js";
import { type FolderAddress, folderAddress, ImportError, MAX_PAGES, planFolder } from "./import-folder.js";
import { toPageBody } from "./page-body.js";
import { fileName, fitsPath, shortened } from "./file-name.js";
import { ImportSources } from "./import-source.js";
import { type ImportedFolder, type PageLink, PageLinks } from "./links.js";
import { PICTURE_TYPES } from "./publish.js";
import { adfToMarkdown, unifyLines } from "./to-markdown.js";

export { ImportError };
export const TOO_LONG = "The names of the pages above it are too long together for this computer.";

export interface ImportOptions {
  /** Where to put the pages, inside the docs folder. Empty for the folder itself. */
  folder: string;
  children: boolean;
  onPage?: ((item: ImportedPage) => void) | undefined;
  onProgress?: (value: SyncProgress) => void;
  /** Folders inside the docs folder that no page may be put in. */
  avoid?: readonly string[];
  /** Refresh this verified copy in place, even if the remote folder was renamed. */
  syncFolder?: { id: string; path: string; spaceId: string };
  onFolder?: (folder: ImportedFolder) => void;
  /** A locally edited document can still have a verified current page in this folder. */
  onVerifiedPage?: (id: string, path: string, version: number) => void;
}
export interface ImportedPage {
  path: string;
  title: string;
  url: string;
  result: "created" | "updated" | "unchanged" | "skipped";
  /** Why it was skipped. */
  reason: string;
  /** What the page has that the doc could not hold. */
  lost: string[];
  /** The draw.io diagrams on the page, if any. */
  diagrams?: SavedDiagram[];
  /** Set when the page could not be read, so nothing is known about it. */
  isUnread?: true;
}

export interface PlannedPage {
  id: string;
  title: string;
  path: string;
  /** Set when an earlier import or publish already tied this page to a doc. */
  link: PageLink | null;
  problem?: string;
}

type BringOptions = Pick<ImportOptions, "onPage" | "onProgress" | "onFolder" | "onVerifiedPage"> & {
  scope?: { plan: Awaited<ReturnType<typeof planFolder>>; sources: ImportSources };
  before?: () => void;
  /** Check the location returned with the body, in case the page moved after the listing. */
  spaceId?: string;
  parents?: ReadonlyMap<string, string>;
};

export function parsePageLink(input: string, site: string): { pageId: string } | { spaceKey: string } | FolderAddress {
  const text = input.trim();
  if (/^\d+$/.test(text)) return { pageId: text };
  const address = text.split("#")[0] ?? "";
  const pageId = pageIdIn(address, site, true);
  if (pageId) return { pageId };
  const url = URL.canParse(address) ? new URL(address) : null;
  if (url && url.hostname !== site) throw new ImportError(`That link is not on ${site}, the site you are connected to.`);
  const folder = url && folderAddress(url, site);
  if (folder) return folder;
  const spaceKey = /^\/wiki\/spaces\/([^/]+)(?:\/(?:overview)?)?$/.exec(url?.pathname ?? "")?.[1];
  if (spaceKey) return { spaceKey: decodeURIComponent(spaceKey) };
  throw new ImportError("Use the address of a page, folder or space, copied from the browser. Short links do not say which page they lead to.");
}

export async function personalSpaceLink(client: ConfluenceClient, site: string): Promise<string> {
  const key = await client.personalSpace();
  if (key === null) throw new ImportError("Your Confluence account has no personal space. Use the address of a page or space.");
  return `https://${site}/wiki/spaces/${encodeURIComponent(key)}`;
}

/** Saves Confluence pages as docs, in folders that mirror the page tree. */
export class Importer {
  constructor(
    private readonly client: ConfluenceClient,
    private readonly site: string,
    private readonly store: DocStore,
    private readonly links: PageLinks,
    private readonly sources?: ImportSources,
  ) {}

  async run(page: string, options: ImportOptions): Promise<ImportedPage[]> {
    const target = parsePageLink(page, this.site);
    if ("folderId" in target) return this.folder(target, options);
    if (options.syncFolder) throw new ImportError("Choose the address of the Confluence folder you imported.");
    const roots = "pageId" in target ? [await this.client.page(target.pageId)] : await this.client.topPages(target.spaceKey);
    const found = roots.filter((root) => root !== null);
    if (found.length === 0) throw new ImportError("Confluence could not find that page, or your account cannot see it.");
    return this.bring(await this.plan(options.children ? found : found.slice(0, 1), options), options, options.avoid);
  }

  private async folder(target: FolderAddress, options: ImportOptions): Promise<ImportedPage[]> {
    const sources = this.sources ?? new ImportSources(this.client, (await this.client.me()).accountId, false);
    const release = await this.links.claimPage(this.site, "folder/" + target.folderId);
    if (!release) throw new ImportError("Another Galley window is already importing this folder.");
    try {
      const plan = await planFolder(this.client, this.site, this.store, sources.accountId, target, options);
      if (!plan.pages.length) throw new ImportError("This Confluence folder has no readable pages.");
      return await this.bring(plan.pages, {
        ...options, spaceId: plan.spaceId, parents: plan.parents, scope: { plan, sources: sources.inFolder(plan) },
      }, options.avoid);
    } finally {
      await release();
    }
  }

  /** `before` runs ahead of every page that is read or written, and may throw to stop there. */
  async bring(plan: readonly PlannedPage[], options: BringOptions, avoid: readonly string[] = []): Promise<ImportedPage[]> {
    if (!plan.length) return [];
    const { onPage, onProgress, before, spaceId, parents, scope } = options;
    const progress = (phase: "reading" | "saving", completed: number) =>
      onProgress?.({ phase, completed, total: plan.length, path: plan[completed]?.path ?? "" });
    // Everything is read first. A page that cannot be read gets no file, so links to it must keep their web address.
    const read = new Map<string, Source | string>();
    progress("reading", 0);
    for (const { id: pageId, path, link, problem } of plan) {
      before?.();
      const source = problem ?? this.whyNot(path, link !== null, avoid) ?? (await this.read(pageId));
      if (typeof source !== "string") {
        if (spaceId && source.page.spaceId !== spaceId) throw new StoreError("conflict", scope ? "A page left the folder's space. Check the folder again." : "A page left your personal space during sync. Check for changes again.");
        if (parents && (source.page.parentId ?? "") !== parents.get(pageId)) throw new StoreError("conflict", "A page moved during sync. Review the folder again.");
      }
      read.set(pageId, source);
      progress("reading", read.size);
    }
    const readable = plan.filter(({ id: pageId }) => typeof read.get(pageId) !== "string");
    if (scope && !scope.plan.existing && !readable.length) throw new ImportError("This Confluence folder has no readable pages.");
    const writer = scope ? await this.inFolder(scope, readable) : this;
    if (scope) options.onFolder?.(scope.plan.folder);
    const prefix = scope ? scope.plan.folder.path + "/" : "";
    const paths = new Map(scope ? [] : await this.knownPages());
    for (const { id, path } of readable) paths.set(id, path.slice(prefix.length));
    const items: ImportedPage[] = [];
    progress("saving", 0);
    for (const planned of plan) {
      const source = read.get(planned.id) as Source | string;
      before?.();
      const saved = await writer.importOne({ ...planned, path: planned.path.slice(prefix.length) }, source, paths);
      const item = prefix ? inWorkspace(saved, prefix) : saved;
      if (scope && typeof source !== "string") options.onVerifiedPage?.(planned.id, planned.path, source.page.version);
      onPage?.(item);
      items.push(item);
      progress("saving", items.length);
    }
    return items;
  }

  private async inFolder({ plan, sources }: NonNullable<BringOptions["scope"]>, readable: PlannedPage[]): Promise<Importer> {
    // Scope writes, attachments and history to the verified tree even when a local folder is a link.
    const store = await plan.verify(new Set(readable.map(({ id }) => id)));
    return new Importer(this.client, this.site, store, new PageLinks(store.root, "inclusive"), sources);
  }

  private whyNot(path: string, isHere: boolean, avoid: readonly string[]): string | null {
    const folder = avoid.find((item) => foldCase(path).startsWith(foldCase(`${item}/`)));
    if (folder !== undefined) return `It belongs to "${folder}", a copy of a Confluence space. Bring its changes with "galley sync" there.`;
    return isHere || fitsPath(this.store.root, path.replace(/\.md$/i, "")) ? null : TOO_LONG;
  }

  /** The page, or why it could not be read. */
  private async read(id: string): Promise<Source | string> {
    try {
      return await this.client.body(id);
    } catch (error: unknown) {
      if (error instanceof ConfluenceError || error instanceof SyntaxError) return error.message;
      throw error;
    }
  }

  private async knownPages(): Promise<[string, string][]> {
    return Object.entries(await this.links.all())
      .filter(([path, link]) => link.site === this.site && !link.source?.folder && !path.startsWith(".galley/") && !this.sourceProblem(link))
      .map(([path, link]) => [link.pageId, path]);
  }

  private sourceProblem(link: PageLink | undefined): string | undefined {
    if (!this.sources || !link) return;
    if (link.replacement) return "Finish or cancel the replacement before importing this page.";
    if (link.isGuess) return "The page for this document has not been confirmed.";
    if (link.source && link.source.accountId !== this.sources.accountId) return "Import this page with the account that copied it.";
  }

  /** Decides every path before anything is written, so links between the pages can be pointed at files. */
  private async plan(roots: Pick<Page, "id" | "title">[], { folder, children, avoid = [] }: ImportOptions): Promise<PlannedPage[]> {
    const links = await this.links.all();
    const existing = new Set((await this.store.list()).map(({ path }) => path));
    const known = new Map<string, string>();
    const blocked = new Map<string, string>();
    const taken = new Set([...existing].map(foldCase));
    const saved = this.sources ? await new PageLinks(this.store.root, "inclusive").all() : links;
    for (const [path, link] of Object.entries(saved)) {
      if (path.startsWith(".galley/")) continue;
      if (link.replacement || link.source) taken.add(foldCase(path));
      if (link.site !== this.site) continue;
      if (this.sources && link.replacement) {
        for (const id of [link.replacement.from, link.replacement.to]) blocked.set(id, this.sourceProblem(link)!);
      }
      if (link.source?.folder || !links[path] || !existing.has(path)) continue;
      if (this.sources && known.has(link.pageId)) blocked.set(link.pageId, "More than one doc has this original. Choose which copy to keep first.");
      known.set(link.pageId, path);
    }
    const avoided = new Set(avoid.map(foldCase));
    const visited = new Set<string>();
    const plan: PlannedPage[] = [];

    const visit = async (item: { id: string; title: string }, kind: "pages" | "folders", parent: string): Promise<void> => {
      if (visited.has(item.id)) return;
      visited.add(item.id);
      const named = shortened(this.store.root, posix.join(parent, fileName(item.title)), item.id);
      let base = avoided.has(foldCase(named)) ? `${named}-${item.id}` : named;
      if (kind === "pages") {
        if (plan.length === MAX_PAGES) throw new ImportError(`That is more than ${MAX_PAGES} pages. Import a smaller part of the tree.`);
        const before = known.get(item.id);
        // "index.md" stands for its folder, and names like "agents.md" hold instructions, so those get the page number too.
        const isUsable = isDocPath(`${base}.md`) && posix.basename(base) !== "index" && !taken.has(foldCase(`${base}.md`));
        const path = before ?? `${isUsable ? base : `${base}-${item.id}`}.md`;
        taken.add(foldCase(path));
        const link = before ? links[before] : undefined;
        plan.push({ id: item.id, title: item.title, path, link: link ?? null, problem: blocked.get(item.id) ?? this.sourceProblem(link) });
        base = path.slice(0, -".md".length);
      }
      if (!children) return;
      for (const child of await this.client.children(kind, item.id)) {
        if (child.type === "page") await visit(child, "pages", base);
        else if (child.type === "folder") await visit(child, "folders", base);
      }
    };
    for (const root of roots) await visit(root, "pages", folder);
    return plan;
  }

  private async importOne({ title, path, link }: PlannedPage, source: Source | string, paths: ReadonlyMap<string, string>): Promise<ImportedPage> {
    const base = { path, title, url: link?.url ?? "", reason: "", lost: [] as string[] };
    if (typeof source === "string") return { ...base, result: "skipped", reason: source, isUnread: true };
    const { page, body } = source;
    const claim = !!this.sources && (link !== null || !!this.sources.scope);
    const release = claim ? await this.links.claim(path) : null;
    try {
      const item = { ...base, title: page.title, url: page.url };
      if (claim) {
        if (!release || JSON.stringify((await this.links.all())[path] ?? null) !== JSON.stringify(link)) {
          return { ...item, result: "skipped", reason: "The page link changed or is in use. Try importing again." };
        }
        if (link && (link.pageId !== page.id || link.spaceId !== page.spaceId || link.site !== this.site)) {
          return { ...item, result: "skipped", reason: "This page changed spaces. Check its original before importing again." };
        }
      }
      if (this.sources?.scope) await this.checkLocation(path, link);
      const current = link ? await this.store.read(path) : null;
      const saveSources = (): Promise<SavedDiagram[]> => saveDiagrams(this.client, this.store, page.id, body.content, posix.dirname(path));
      if (link && page.version < link.version) return { ...item, result: "skipped", reason: "Confluence sent an older version of this page. Try again later." };
      const origin = await this.sources?.forPage(page);
      if (link && page.version === link.version && (!link.retryPictures || current?.hash !== link.hash)) {
        const diagrams = await saveSources();
        if (diagrams.length || origin) {
          const next = { ...link, ...(diagrams.length ? { diagrams: this.located(diagrams) } : {}), ...(origin ? { source: origin, url: page.url } : {}) };
          if (!(await this.links.swap(path, link, next))) throw new StoreError("conflict", "This page link changed. Try importing again.");
        }
        return { ...item, result: "unchanged", lost: link.lost ?? [], ...(diagrams.length ? { diagrams } : {}) };
      }
      if (link && current?.hash !== link.hash) {
        return { ...item, result: "skipped", reason: "It changed both here and in Confluence. Publish or undo your edits first." };
      }
      if (link && link.version !== -1 && link.hasPictures !== false && await changedPictures(this.store, await this.links.originals(link))) {
        return { ...item, result: "skipped", reason: "A picture changed here. Publish or undo that edit before refreshing the doc." };
      }
      if (link && current && !link.isImported && !isPlain(current)) {
        return { ...item, result: "skipped", reason: "It was written here, and the page cannot hold all of it. Copy the changes over by hand." };
      }
      const pictures = await this.downloadPictures(page, body.content, posix.dirname(path));
      const converted = convertPage({ page, body, path, root: this.store.root, site: this.site, paths, pictures });
      const { markdown, lost } = converted;
      const diagrams = await saveSources();
      if (this.sources?.scope) await this.checkLocation(path, link);
      const doc = current ? await this.store.save(path, markdown, current.hash, "synced") : await this.store.create(path, markdown, "synced");
      await this.remember(doc, page, converted, diagrams, origin, link);
      return { ...item, result: current ? "updated" : "created", lost, ...(diagrams.length ? { diagrams } : {}) };
    } catch (error: unknown) {
      const isExpected = error instanceof ConfluenceError || error instanceof StoreError || error instanceof RangeError;
      if (!isExpected) throw error;
      return { ...base, result: "skipped", reason: error.message };
    } finally {
      await release?.();
    }
  }

  /** Sync never follows a local link, including one to a different document with identical text. */
  private async checkLocation(path: string, link: PageLink | null): Promise<void> {
    const target = link ? await this.store.resolveFile(path) : await this.store.locate(path);
    if (target !== join(this.store.root, path)) throw new StoreError("conflict", "The local path changed. Check the folder and try again.");
  }

  private async downloadPictures(page: Page, content: AdfNode[], folder: string): Promise<Pictures> {
    const wanted = new Set(unifyLines(findPictures(content)));
    const saved: Pictures = { paths: new Map(), hashes: new Map(), retry: false };
    if (wanted.size === 0) return saved;
    for (const { id, name, fileId } of await this.client.attachments(page.id)) {
      const extension = posix.extname(name).toLowerCase();
      if (!wanted.has(fileId) || !PICTURE_TYPES[extension]) continue;
      // The file id is in the name, so a new version of a picture is a new file.
      const stem = `assets/${fileName(posix.basename(name, posix.extname(name)))}-${fileName(fileId).slice(0, 8)}`;
      try {
        const bytes = await this.client.download(page.id, id);
        const hash = pictureHash(bytes);
        const file = await this.savePicture(folder, stem, extension, bytes, hash);
        saved.paths.set(fileId, encodePath(file));
        saved.hashes.set(posix.join(folder, file), hash);
      } catch (error: unknown) {
        // The text matters more. The missing picture is marked in the doc and reported as lost.
        if (!(error instanceof ConfluenceError)) throw error;
        saved.retry = true;
      }
    }
    return saved;
  }

  /** A local edit or a name collision keeps its file, even when the reader chooses Confluence's version in a conflict. */
  private async savePicture(folder: string, stem: string, extension: string, bytes: Uint8Array, hash: string): Promise<string> {
    for (const file of [stem + extension, `${stem}-${hash.slice(0, 12)}${extension}`]) {
      const path = posix.join(folder, file);
      await this.store.addFile(path, bytes);
      if (pictureHash(await this.store.readFile(path)) === hash) return file;
    }
    throw new StoreError("exists", `"${stem + extension}" already has local edits. Move it aside before importing this picture.`);
  }

  private async remember(doc: Doc, page: Page, { lost, originals, retryPictures }: Converted, diagrams: SavedDiagram[], source: PageLink["source"], before: PageLink | null): Promise<void> {
    const link: PageLink = {
      pageId: page.id,
      spaceId: page.spaceId,
      site: this.site,
      url: page.url,
      version: page.version,
      hash: doc.hash,
      isImported: true,
      ...(source ? { source } : {}),
      ...(retryPictures ? { retryPictures: true } : {}),
      ...(lost.length ? { lost } : {}),
      diagrams: this.located(diagrams),
    };
    if (!source || (!before && !source.folder)) return this.links.set(doc.path, link, originals);
    if (!(await this.links.swap(doc.path, before, link, originals))) throw new StoreError("conflict", "This page link changed. Try importing again.");
  }

  /** With full paths. The files stay where they are when the doc moves. */
  private located(diagrams: SavedDiagram[]): SavedDiagram[] {
    const full = (path: string | null): string | null => path && join(this.store.root, path);
    return diagrams.map((diagram) => ({ ...diagram, file: full(diagram.file), preview: full(diagram.preview) }));
  }
}

function inWorkspace(saved: ImportedPage, prefix: string): ImportedPage {
  const diagrams = saved.diagrams?.map((diagram) => ({
    ...diagram, file: diagram.file && prefix + diagram.file, preview: diagram.preview && prefix + diagram.preview,
  }));
  return { ...saved, path: prefix + saved.path, ...(diagrams ? { diagrams } : {}) };
}

/** True when nothing in the source would be missing from a copy made from its page: no frontmatter, comments or diagrams. */
function isPlain({ path, title, markdown }: Doc): boolean {
  const { adf, assets } = toPageBody({ path, markdown }, () => null);
  const copy = adfToMarkdown(title, adf.content, { picture: () => null, link: (href) => href });
  return assets.length === 0 && copy.markdown.trim() === markdown.trim();
}

function findPictures(nodes: AdfNode[]): string[] {
  return nodes.flatMap((node) => [
    ...(node.type === "media" || node.type === "mediaInline" ? [String(node.attrs?.["id"] ?? "")] : []),
    ...findPictures(node.content ?? []),
  ]);
}
