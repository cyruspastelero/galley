import { join, posix } from "node:path";
import { type DocStore, foldCase, isDocPath, StoreError } from "../server/store.js";
import { type ChildRef, type ConfluenceClient, parseSite, type Space } from "./client.js";
import { fileName, fitsPath, shortened } from "./file-name.js";
import type { ImportOptions, PlannedPage } from "./import.js";
import { type ImportedFolder, type PageLink, PageLinks } from "./links.js";

export class ImportError extends Error {}
export const MAX_PAGES = 500;
export interface FolderAddress {
  folderId: string;
  spaceKey: string;
}

/** Query and fragment fields on shared links never choose the folder or the account. */
export function folderAddress(url: URL, site: string): FolderAddress | null {
  const parts = /^\/(?:wiki\/)?spaces\/([^/]+)\/folders?\/(\d+)\/?$/.exec(url.pathname);
  if (!parts) return null;
  if (url.protocol !== "https:" || url.host !== site || parseSite(url.href) !== site || url.username || url.password) {
    throw new ImportError("Use the full HTTPS address of a folder on your connected Confluence site.");
  }
  try {
    const spaceKey = decodeURIComponent(parts[1]!);
    if (/^[^/\\?#\s\p{Cc}]+$/u.test(spaceKey)) return { spaceKey, folderId: parts[2]! };
  } catch (error: unknown) {
    if (!(error instanceof URIError)) throw error;
  }
  throw new ImportError("The Confluence folder address has an invalid space key.");
}

interface SavedPage {
  path: string;
  link: PageLink;
}
interface Branch {
  id: string;
  type: "pages" | "folders";
  path: string;
  trail: string[];
}

const changed = () => new ImportError("The folder or one of its pages moved in Confluence. Check the folder and try again.");
const missing = "This page is no longer in the Confluence folder, or you no longer have access. The local copy was kept.";
const inside = (path: string, folder: string) => path.startsWith(folder + "/");
const overlaps = (path: string, other: string) => path === other || inside(path, other) || inside(other, path);

/** Reserve both a page's file and the directory that holds its children. */
class Locations {
  private readonly reserved = new Set<string>();
  private readonly owned = new Set<string>();

  constructor(private readonly store: DocStore, private readonly avoid: string[], files: string[], saved: ReadonlyMap<string, SavedPage>) {
    for (const file of files) this.reserved.add(foldCase(file.replace(/\.md$/i, "")));
    for (const { path } of saved.values()) {
      for (let parent = posix.dirname(path); parent !== "."; parent = posix.dirname(parent)) this.owned.add(parent);
    }
  }

  async choose(parent: string, { title, id }: { title: string; id: string }, page = false): Promise<string> {
    const base = shortened(this.store.root, posix.join(parent, fileName(title)), id);
    for (let n = 0; n < 1000; n++) {
      const name = n === 0 ? base : n === 1 ? `${base}-${id}` : `${base}-${id}-${n}`;
      if (!fitsPath(this.store.root, name)) throw new ImportError("The names in this folder are too long to save here.");
      if (page && (!isDocPath(name + ".md") || posix.basename(name) === "index")) continue;
      const key = foldCase(name);
      if (this.reserved.has(key) || this.avoid.some((path) => overlaps(key, path))) continue;
      if (!(await this.store.isGone(name + ".md"))) continue;
      if (!(await this.store.isGone(name))) {
        if (page || !this.owned.has(name)) continue;
        await this.store.within(name);
      }
      this.reserved.add(key);
      return name;
    }
    throw new ImportError(`There is no free name for "${title}" in this folder.`);
  }
}

/** The folder identity is stored on its own copies only. An ordinary import or mirror of a page is independent. */
async function destination(store: DocStore, site: string, account: string, space: Space, root: { id: string; title: string }, options: ImportOptions) {
  const links = new PageLinks(store.root, "inclusive");
  const all = await links.all();
  const saved = new Map<string, SavedPage>();
  const blocked = new Set<string>();
  let path: string | undefined;
  for (const [file, link] of Object.entries(all)) {
    if (link.site !== site || file.startsWith(".galley/")) continue;
    if (link.replacement) {
      blocked.add(link.replacement.from);
      blocked.add(link.replacement.to);
    }
    const source = link.source;
    if (source?.folder?.id !== root.id) continue;
    if (source.folder.root !== store.root) throw new ImportError("Open the workspace where you first imported this folder.");
    if (link.spaceId !== space.id || source.accountId !== account) throw new ImportError("This folder was copied from another space or account.");
    if (path && source.folder.path !== path) throw new ImportError("More than one local folder is linked to this Confluence folder.");
    path = source.folder.path;
    if (!inside(file, path) || !source.reviewOnly || saved.has(link.pageId)) throw new ImportError("A copy moved or has an ambiguous folder link. Check its location before syncing.");
    saved.set(link.pageId, { path: file, link });
  }
  const sync = options.syncFolder;
  if (sync && (sync.id !== root.id || sync.spaceId !== space.id || sync.path !== path)) {
    throw new ImportError("This local folder no longer matches the selected Confluence folder.");
  }
  const avoid = (options.avoid ?? []).map(foldCase);
  const locations = new Locations(store, avoid, [...Object.keys(all), ...await links.added()], saved);
  const existing = path !== undefined;
  if (path === undefined) {
    if (options.folder) await checkPath(store, options.folder, avoid);
    path = await locations.choose(options.folder, root);
  } else {
    await checkPath(store, path, avoid);
    await store.within(path);
  }
  const folder: ImportedFolder = { id: root.id, title: root.title, spaceKey: space.key, path, root: store.root };
  return { folder, locations, saved, blocked, existing };
}

async function checkPath(store: DocStore, path: string, avoid: string[]): Promise<void> {
  if (await store.locate(path) !== join(store.root, path) || avoid.some((other) => overlaps(foldCase(path), other))) {
    throw new StoreError("invalid", "Choose a real folder outside the copy of your Confluence space.");
  }
}

/** All page bodies are checked against this listing before any of them are saved. */
export async function planFolder(client: ConfluenceClient, site: string, store: DocStore, account: string, target: FolderAddress, options: ImportOptions) {
  const space = await client.spaceByKey(target.spaceKey);
  const root = space && await client.container("folder", target.folderId, space.id);
  if (!space || !root || !account) throw new ImportError("Confluence could not find that folder in this space, or your account cannot see it.");
  const { folder, locations, saved, blocked, existing } = await destination(store, site, account, space, root, options);
  const pages: PlannedPage[] = [];
  const parents = new Map<string, string>();
  const trails = new Map<string, string[]>();
  const seen = new Set([root.id]);
  const branches: { parent: Branch; pages: string[] }[] = [];

  const visit = async (parent: Branch): Promise<void> => {
    options.onProgress?.({ phase: "listing", completed: pages.length, total: 0, path: parent.path });
    const children = await client.children(parent.type, parent.id, true);
    if (children.length || parent.id === root.id) branches.push({ parent, pages: children.filter((child) => child.type === "page").map(({ id }) => id) });
    for (const child of children) {
      if (child.type !== "page" && child.type !== "folder") continue;
      if (!/^\d+$/.test(child.id) || seen.has(child.id)) throw changed();
      seen.add(child.id);
      parents.set(child.id, parent.id);
      const isPage = child.type === "page";
      const before = isPage ? saved.get(child.id) : undefined;
      const path = before ? before.path.slice(0, -3) : await locations.choose(parent.path, child, isPage);
      if (isPage) {
        if (pages.length >= MAX_PAGES) throw new ImportError(`That is more than ${MAX_PAGES} pages. Import a smaller part of the tree.`);
        const planned = await pageAt(store, child, path, before, blocked.has(child.id));
        pages.push(planned);
        trails.set(child.id, parent.trail);
      }
      if (options.children) await visit({ id: child.id, type: isPage ? "pages" : "folders", path, trail: [...parent.trail, child.title] });
    }
  };
  await visit({ id: root.id, type: "folders", path: folder.path, trail: [space.name, root.title] });
  if (options.children) for (const [id, { path, link }] of saved) {
    if (!seen.has(id)) pages.push({ id, path, link, title: link.source!.title, problem: missing });
  }
  const verify = async (readable: ReadonlySet<string>) => {
    // A moved ancestor can take an entire subtree out of scope without changing any page versions.
    for (const [completed, { parent: branch, pages }] of branches.entries()) {
      options.onProgress?.({ phase: "checking", completed, total: branches.length, path: branch.path });
      const current = branch.type === "folders" ? await client.container("folder", branch.id, space.id) : await client.page(branch.id);
      if (!current || current.id !== branch.id || ("spaceId" in current && current.spaceId !== space.id)) throw changed();
      if (branch.id === root.id ? current.title !== root.title : current.parentId !== parents.get(branch.id)) throw changed();
      // Check previously read leaves in batches. A leaf can move while another body is downloading.
      const expected = pages.filter((id) => readable.has(id));
      if (!expected.length) continue;
      const members = await client.children(branch.type, branch.id, true);
      const ids = new Set(members.filter((child) => child.type === "page").map(({ id }) => id));
      if (expected.some((id) => !ids.has(id))) throw changed();
    }
    if (!existing) {
      if (!(await store.isGone(folder.path))) throw new StoreError("exists", "Another file or folder appeared here. Try importing again.");
      await store.ensureFolder(folder.path);
    }
    return store.within(folder.path);
  };
  return { folder, pages, parents, trails, existing, verify, spaceId: space.id };
}

async function pageAt(store: DocStore, { id, title }: ChildRef, base: string, before: SavedPage | undefined, pending: boolean): Promise<PlannedPage> {
  const link = before?.link ?? null;
  const path = before?.path ?? base + ".md";
  let problem: string | undefined;
  if (pending) problem = "Finish or cancel the replacement before importing this page.";
  else if (link?.isGuess) problem = "The page for this document has not been confirmed.";
  else if (link && (await store.isGone(path) || await store.resolveFile(path) !== join(store.root, path))) {
    problem = "The local document is missing or points to a different file. Check its location first.";
  }
  return { id, title, path, link, problem };
}
