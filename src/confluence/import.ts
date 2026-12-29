import { join, posix } from "node:path";
import { encodePath } from "../core/html.js";
import { summarize } from "../core/document.js";
import type { Doc } from "../core/types.js";
import { type DocStore, foldCase, isDocPath, StoreError } from "../server/store.js";
import { type AdfNode, type PlacedFile, placeAssets } from "./adf.js";
import { type ConfluenceClient, ConfluenceError, type Page } from "./client.js";
import { type Addresses, addressesIn, hashFiles } from "./addresses.js";
import { saysTheSame } from "./compare.js";
import { type SavedDiagram, saveDiagrams } from "./drawio.js";
import { type Original, type Originals, pack, pairUp } from "./originals.js";
import { type BodyBlock, toPageBody } from "./page-body.js";
import { fileName, fitsPath, shortened } from "./file-name.js";
import type { PageLink, PageLinks } from "./links.js";
import { PICTURE_TYPES } from "./publish.js";
import { adfToMarkdown, unifyLines } from "./to-markdown.js";

const MAX_PAGES = 500;
export const TOO_LONG = "The names of the pages above it are too long together for this computer.";

export interface ImportOptions {
  /** Where to put the pages, inside the docs folder. Empty for the folder itself. */
  folder: string;
  children: boolean;
  onPage?: ((item: ImportedPage) => void) | undefined;
  /** Folders inside the docs folder that no page may be put in. */
  avoid?: readonly string[];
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
export class ImportError extends Error {}

interface Source {
  page: Page;
  body: unknown;
}

interface Converted {
  markdown: string;
  lost: string[];
  originals: Originals;
}

export interface PlannedPage {
  id: string;
  title: string;
  path: string;
  /** Set when an earlier import or publish already tied this page to a doc. */
  link: PageLink | null;
}

function pageIdIn(href: string, site: string): string | null {
  if (!URL.canParse(href)) return null;
  const url = new URL(href);
  if (url.hostname !== site || url.hash) return null;
  return /\/pages\/(\d+)(?:\/|$)/.exec(url.pathname)?.[1] ?? /^\d+$/.exec(url.searchParams.get("pageId") ?? "")?.[0] ?? null;
}

/** A relative link on a page leads somewhere on its site. Kept as it is, it would lead to a file in the docs folder. */
function absolute(href: string, pageUrl: string): string {
  if (href.startsWith("#")) return href;
  return URL.canParse(href) ? href : URL.canParse(href, pageUrl) ? new URL(href, pageUrl).href : "#";
}

export function parsePageLink(input: string, site: string): { pageId: string } | { spaceKey: string } {
  const text = input.trim();
  if (/^\d+$/.test(text)) return { pageId: text };
  const address = text.split("#")[0] ?? "";
  const pageId = pageIdIn(address, site);
  if (pageId) return { pageId };
  const url = URL.canParse(address) ? new URL(address) : null;
  if (url && url.hostname !== site) throw new ImportError(`That link is not on ${site}, the site you are connected to.`);
  const spaceKey = /^\/wiki\/spaces\/([^/]+)(?:\/(?:overview)?)?$/.exec(url?.pathname ?? "")?.[1];
  if (spaceKey) return { spaceKey: decodeURIComponent(spaceKey) };
  throw new ImportError("Use the address of a page or space, copied from the browser. Short links do not say which page they lead to.");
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
  ) {}

  async run(page: string, options: ImportOptions): Promise<ImportedPage[]> {
    const target = parsePageLink(page, this.site);
    const roots = "pageId" in target ? [await this.client.page(target.pageId)] : await this.client.topPages(target.spaceKey);
    const found = roots.filter((root) => root !== null);
    if (found.length === 0) throw new ImportError("Confluence could not find that page, or your account cannot see it.");
    return this.bring(await this.plan(options.children ? found : found.slice(0, 1), options), options, options.avoid);
  }

  /** `before` runs ahead of every page that is read or written, and may throw to stop there. */
  async bring(plan: readonly PlannedPage[], { onPage, before }: Pick<ImportOptions, "onPage"> & { before?: () => void }, avoid: readonly string[] = []): Promise<ImportedPage[]> {
    // Everything is read first. A page that cannot be read gets no file, so links to it must keep their web address.
    const read = new Map<string, Source | string>();
    for (const { id: pageId, path, link } of plan) {
      before?.();
      read.set(pageId, this.whyNot(path, link !== null, avoid) ?? (await this.read(pageId)));
    }
    const readable = plan.filter(({ id: pageId }) => typeof read.get(pageId) !== "string");
    const paths = new Map([...(await this.knownPages()), ...readable.map(({ id: pageId, path }) => [pageId, path] as const)]);
    const items: ImportedPage[] = [];
    for (const planned of plan) {
      const source = read.get(planned.id) as Source | string;
      before?.();
      const item = await this.importOne(planned, source, paths);
      onPage?.(item);
      items.push(item);
    }
    return items;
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
      .filter(([path, link]) => link.site === this.site && !path.startsWith(".galley/"))
      .map(([path, link]) => [link.pageId, path]);
  }

  /** Decides every path before anything is written, so links between the pages can be pointed at files. */
  private async plan(roots: Pick<Page, "id" | "title">[], { folder, children, avoid = [] }: ImportOptions): Promise<PlannedPage[]> {
    const links = await this.links.all();
    const existing = new Set((await this.store.list()).map(({ path }) => path));
    const known = new Map(Object.entries(links).filter(([path, link]) => link.site === this.site && existing.has(path)).map(([path, link]) => [link.pageId, path]));
    const taken = new Set([...existing].map(foldCase));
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
        plan.push({ id: item.id, title: item.title, path, link: before ? (links[before] ?? null) : null });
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
    try {
      const item = { ...base, title: page.title, url: page.url };
      const current = link ? await this.store.read(path) : null;
      const saveSources = (): Promise<SavedDiagram[]> => saveDiagrams(this.client, this.store, page.id, (body as AdfNode | null)?.content ?? [], posix.dirname(path));
      if (link && page.version === link.version) {
        const diagrams = await saveSources();
        if (diagrams.length) await this.links.set(path, { ...link, diagrams: this.located(diagrams) });
        return { ...item, result: "unchanged", lost: link.lost ?? [], ...(diagrams.length ? { diagrams } : {}) };
      }
      if (link && current?.hash !== link.hash) {
        return { ...item, result: "skipped", reason: "It changed both here and in Confluence. Publish or undo your edits first." };
      }
      if (link && current && !link.isImported && !isPlain(current)) {
        return { ...item, result: "skipped", reason: "It was written here, and the page cannot hold all of it. Copy the changes over by hand." };
      }
      const { markdown, lost, originals } = await this.convert(page, body, path, paths);
      const diagrams = await saveSources();
      const doc = current ? await this.store.save(path, markdown, current.hash, "synced") : await this.store.create(path, markdown, "synced");
      await this.remember(doc, page, lost, originals, diagrams);
      return { ...item, result: current ? "updated" : "created", lost, ...(diagrams.length ? { diagrams } : {}) };
    } catch (error: unknown) {
      const isExpected = error instanceof ConfluenceError || error instanceof StoreError || error instanceof RangeError;
      if (!isExpected) throw error;
      return { ...base, result: "skipped", reason: error.message };
    }
  }

  private async convert(page: Page, body: unknown, path: string, paths: ReadonlyMap<string, string>): Promise<Converted> {
    const raw = (body as AdfNode | null)?.content ?? [];
    const content = unifyLines(raw);
    const folder = posix.dirname(path);
    const pictures = await this.downloadPictures(page, content, folder);
    const { markdown, blocks: converted } = adfToMarkdown(page.title, content, {
      picture: (fileId) => pictures.get(fileId) ?? null,
      link: (href) => {
        const target = paths.get(pageIdIn(absolute(href, page.url), this.site) ?? "");
        return target ? encodePath(posix.relative(folder, target)) : absolute(href, page.url);
      },
    });
    const ids = new Map([...paths].map(([id, file]) => [file, id]));
    const files = [...pictures.values()].map((file) => posix.join(folder, decodeURIComponent(file)));
    const { address, targets }: Addresses = addressesIn(this.store.root, (file) => (ids.has(file) ? `${this.site}/${ids.get(file)}` : null), await hashFiles(this.store, files));
    const { blocks, assets } = toPageBody({ path, markdown }, (file) => (ids.has(file) ? `https://${this.site}/wiki/pages/${ids.get(file)}` : null), address);
    const placed = new Map<number, PlacedFile>(assets.map(({ index }) => [index, { fileId: "x", collection: "x", alt: "", size: null, isDiagram: false }]));
    const pairs = pairUp(content, converted, blocks);
    let next = 0;
    const kept = pairs.map(({ blocks: own, ...pair }): Original => {
      const rebuilt = own.map((index) => blocks[index] as BodyBlock).flatMap(({ nodes }) => nodes);
      if (pair.lost.length === 0 && !this.survives(pair.nodes, page.url, rebuilt, placed)) pair.lost.push("some formatting");
      // What goes back is what Confluence sent, not the copy with its line ends made the same.
      return { ...pair, nodes: raw.slice(next, (next += pair.nodes.length)) };
    });
    const title = summarize(path, markdown, "").title;
    const lost = [...(title === page.title.replace(/\s+/g, " ").trim() ? [] : ["the exact title"]), ...kept.flatMap((block) => block.lost)];
    const originals: Originals = { format: 1, title: { page: page.title, doc: title }, targets: targets(), blocks: kept };
    // Before the doc is written: a page nested too deeply to remember fails here, and leaves nothing half done.
    pack(originals);
    return { markdown, lost: [...new Set(lost)], originals };
  }

  /** Compares a block with what its Markdown turns back into. This catches losses the converter does not know about. */
  private survives(content: AdfNode[], pageUrl: string, rebuilt: AdfNode[], placed: ReadonlyMap<number, PlacedFile>): boolean {
    return saysTheSame(content, placeAssets({ type: "doc", version: 1, content: rebuilt }, placed).content, (href) => {
      const address = absolute(href, pageUrl);
      return pageIdIn(address, this.site) ?? address;
    });
  }

  private async downloadPictures(page: Page, content: AdfNode[], folder: string): Promise<Map<string, string>> {
    const wanted = new Set(findPictures(content));
    if (wanted.size === 0) return new Map();
    const saved = new Map<string, string>();
    for (const { id, name, fileId } of await this.client.attachments(page.id)) {
      const extension = posix.extname(name).toLowerCase();
      if (!wanted.has(fileId) || !PICTURE_TYPES[extension]) continue;
      // The file id is in the name, so a new version of a picture is a new file.
      const file = `assets/${fileName(posix.basename(name, posix.extname(name)))}-${fileName(fileId).slice(0, 8)}${extension}`;
      try {
        await this.store.addFile(posix.join(folder, file), await this.client.download(page.id, id));
        saved.set(fileId, encodePath(file));
      } catch (error: unknown) {
        // The text matters more. The missing picture is marked in the doc and reported as lost.
        if (!(error instanceof ConfluenceError)) throw error;
      }
    }
    return saved;
  }

  private remember(doc: Doc, page: Page, lost: string[], originals: Originals, diagrams: SavedDiagram[]): Promise<void> {
    const link: PageLink = {
      pageId: page.id,
      spaceId: page.spaceId,
      site: this.site,
      url: page.url,
      version: page.version,
      hash: doc.hash,
      isImported: true,
      ...(lost.length ? { lost } : {}),
      diagrams: this.located(diagrams),
    };
    return this.links.set(doc.path, link, originals);
  }

  /** With full paths. The files stay where they are when the doc moves. */
  private located(diagrams: SavedDiagram[]): SavedDiagram[] {
    const full = (path: string | null): string | null => path && join(this.store.root, path);
    return diagrams.map((diagram) => ({ ...diagram, file: full(diagram.file), preview: full(diagram.preview) }));
  }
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
