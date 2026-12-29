import { posix } from "node:path";
import type { DocStore } from "../server/store.js";
import { changedPictures } from "./addresses.js";
import { findStrays, type Stray } from "./strays.js";
import type { PageLink, PageLinks } from "./links.js";
import type { MirrorRecord } from "./mirrors.js";
import type { SpaceNode } from "./space-tree.js";

export interface MirrorDoc {
  path: string;
  title: string;
  hash: string;
  hasPictureChanges?: boolean;
  /** Null for a doc that is not a page of the space yet. */
  link: PageLink | null;
}
export type LinkedDoc = MirrorDoc & { link: PageLink };
export interface MirrorDocs {
  docs: MirrorDoc[];
  /** By page id. */
  linked: ReadonlyMap<string, LinkedDoc>;
  /** Pages whose doc was deleted here. `path` is what the link is kept under, which can be in the trash. */
  deleted: ReadonlyMap<string, { path: string; link: PageLink }>;
  /** Files that were moved without Galley. Their links are still under the old path. */
  strayed: Stray[];
}

export const isEdited = ({ hash, link, hasPictureChanges }: LinkedDoc): boolean => hash === "" || hash !== link.hash || hasPictureChanges === true;

/** Where a doc was before it went to the trash. */
export function originOf(path: string): string {
  return path.replace(/^\.galley\/trash\/[^/]+\//, "");
}

/** The folder that holds the docs under this one. Empty for an index at the top. */
export function folderOf(path: string): string {
  if (path === "index.md") return "";
  return path.replace(/\/index\.md$/i, "").replace(/\.md$/i, "");
}

export async function readDocs(store: DocStore, links: PageLinks, record: Pick<MirrorRecord, "site" | "spaceId" | "nodes">): Promise<MirrorDocs> {
  const [listed, all] = [await store.listHashed(), await links.all()];
  const isOwn = (link: PageLink | undefined): link is PageLink => link?.site === record.site && link.spaceId === record.spaceId;
  const docs = listed.map(({ path, title, hash }): MirrorDoc => ({ path, title, hash, link: isOwn(all[path]) ? all[path] : null }));
  const linked = new Map<string, LinkedDoc>();
  for (const doc of docs) if (doc.link && !linked.has(doc.link.pageId)) linked.set(doc.link.pageId, doc as LinkedDoc);
  const present = new Set(docs.map(({ path }) => path));
  const deleted = new Map<string, { path: string; link: PageLink }>();
  for (const [path, link] of Object.entries(all)) {
    if (present.has(path) || !isOwn(link) || linked.has(link.pageId)) continue;
    if ((deleted.get(link.pageId)?.link.version ?? -1) < link.version) deleted.set(link.pageId, { path, link });
  }
  const titles = new Map(record.nodes.map(({ id, title }) => [id, title]));
  const missing = [...deleted.values()].map(({ path, link }) => ({ path, link, title: titles.get(link.pageId) }));
  const { strays: strayed, gone } = await findStrays(store, links, docs.filter(({ path }) => !all[path]), missing);
  const byPath = new Map(docs.map((doc) => [doc.path, doc]));
  for (const { to, link, isGuess } of strayed) {
    const doc = byPath.get(to)!;
    doc.link = isGuess ? { ...link, isGuess } : link;
    linked.set(link.pageId, doc as LinkedDoc);
  }
  for (const doc of linked.values()) {
    if (isEdited(doc) || doc.link.hasPictures === false) continue;
    doc.hasPictureChanges = await changedPictures(store, await links.originals(doc.link));
  }
  return { docs, linked, deleted: new Map(gone.map(({ path, link }) => [link.pageId, { path, link }])), strayed };
}

/** Which folder here stands for which page or folder in Confluence. */
export class Places {
  private readonly nodes: ReadonlyMap<string, SpaceNode>;
  private readonly folders = new Map<string, string>();
  private readonly byPath: ReadonlyMap<string, MirrorDoc>;

  /** `fixed` are folders whose place is already decided, by id. They win over what the nodes say. */
  constructor(
    nodes: readonly SpaceNode[],
    private readonly docs: MirrorDocs,
    private readonly homeId: string | null,
    private readonly fixed: ReadonlyMap<string, string> = new Map(),
    fixedFolders: ReadonlySet<string> = new Set(),
  ) {
    this.nodes = new Map(nodes.map((node) => [node.id, node]));
    this.byPath = new Map(docs.docs.map((doc) => [doc.path, doc]));
    for (const id of new Set([...nodes.filter((node) => this.isFolder(node)).map((node) => node.id), ...fixedFolders])) {
      const folder = this.folderFor(id);
      if (folder) this.folders.set(folder, id);
    }
  }

  /** The folder with everything that is under this page or folder. Null when nothing here stands for it. */
  folderFor(id: string, seen: ReadonlySet<string> = new Set()): string | null {
    if (id === "") return "";
    const decided = this.fixed.get(id);
    if (decided !== undefined) return decided;
    const doc = this.docs.linked.get(id);
    if (doc) return folderOf(doc.path);
    const deleted = this.docs.deleted.get(id);
    if (deleted) return folderOf(originOf(deleted.path));
    const node = this.nodes.get(id);
    if (!node || !this.isFolder(node) || seen.has(id)) return null;
    const parent = this.folderFor(node.parentId, new Set([...seen, id])) ?? "";
    return posix.join(parent, node.name ?? "");
  }

  /** What a doc is under here: the id of a page or folder, "new:" and a path for a doc without a page, or empty for the top. */
  parentOf(path: string): string {
    for (let folder = posix.dirname(path); folder !== "."; folder = posix.dirname(folder)) {
      const container = this.folders.get(folder);
      if (container) return container;
      for (const candidate of [`${folder}.md`, `${folder}/index.md`]) {
        const doc = candidate === path ? undefined : this.byPath.get(candidate);
        if (doc) return doc.link?.pageId ?? `new:${doc.path}`;
      }
    }
    return "";
  }

  /** Also true for a page that could not be copied. The docs under it are in a folder of its name all the same. */
  private isFolder({ id, kind, name }: SpaceNode): boolean {
    return name !== undefined && (kind === "folder" || !(this.docs.linked.has(id) || this.docs.deleted.has(id)));
  }

  /** The nearest page above, looking through folders. That is all a page link remembers. */
  nearestPage(id: string): string {
    const node = this.nodes.get(id);
    return node?.kind === "folder" ? this.nearestPage(node.parentId) : id;
  }

  folder(id: string): SpaceNode | null {
    const node = this.nodes.get(id);
    return node && this.isFolder(node) ? node : null;
  }

  /** Where both sides last agreed this page is. */
  baseOf(id: string): string | undefined {
    return this.nodes.get(id)?.parentId;
  }

  /** The top of the space is under its home page as far as Confluence shows it, so going there from the home page is no move. */
  isMove(from: string, to: string): boolean {
    return from !== to && !(to === "" && from === this.homeId);
  }

  isHome(id: string): boolean {
    return id === this.homeId;
  }

  folderPaths(): ReadonlyMap<string, string> {
    return this.folders;
  }
}

export type ChangeKind = "new" | "edited" | "moved" | "deleted";
export interface MirrorChange {
  path: string;
  title: string;
  kind: ChangeKind;
}

/** What a push would send, from what is known here. Docs in a conflict are left out. */
export function findChanges(state: MirrorDocs, places: Places, nodes: readonly SpaceNode[], inConflict: ReadonlySet<string>): MirrorChange[] {
  const changes: MirrorChange[] = [];
  for (const doc of state.docs) {
    const { path, title, link } = doc;
    if (!link) changes.push({ path, title, kind: "new" });
    else if (!inConflict.has(link.pageId)) {
      if (isEdited(doc as LinkedDoc)) changes.push({ path, title, kind: "edited" });
      const base = places.baseOf(link.pageId);
      if (base !== undefined && !places.isHome(link.pageId) && places.isMove(base, places.parentOf(path))) changes.push({ path, title, kind: "moved" });
    }
  }
  for (const { id, title, kind } of nodes) {
    const gone = kind === "page" && !inConflict.has(id) ? state.deleted.get(id) : undefined;
    if (gone) changes.push({ path: originOf(gone.path), title, kind: "deleted" });
  }
  return changes;
}
