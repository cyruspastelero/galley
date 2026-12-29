import { posix } from "node:path";
import { type DocStore, foldCase, isDocPath, StoreError } from "../server/store.js";
import { isDrawioName } from "./drawio.js";
import { fileName, fitsPath, shortened } from "./file-name.js";
import { type PlannedPage, TOO_LONG } from "./import.js";
import { deferredLinks, followRenames } from "./repair-links.js";
import type { PageLinks } from "./links.js";
import { folderOf, isEdited, type LinkedDoc, type MirrorDocs, originOf, Places, readDocs } from "./mirror-docs.js";
import type { MirrorRecord, StoredConflict } from "./mirrors.js";
import { moveDocs } from "./move-doc.js";
import type { PullScope } from "./pull-scope.js";
import type { SpaceNode } from "./space-tree.js";

const MAX_ROUNDS = 5;

export interface PlacedSpace {
  nodes: SpaceNode[];
  previousPaths?: Record<string, string>;
  /** Pages to read: new ones, and those that changed in Confluence only. */
  wanted: PlannedPage[];
  /** Those of them that did not change, but were copied before Galley remembered the blocks of a page, or looked for its draw.io diagrams. */
  rereads: Set<string>;
  conflicts: StoredConflict[];
  problems: string[];
}

const nothing = (): PlacedSpace => ({ nodes: [], wanted: [], rereads: new Set(), conflicts: [], problems: [] });

/**
 * Puts the docs where their pages are in Confluence, and decides which pages to read. A doc that was moved here stays, and
 * so does every text. `stale` has the old place of pages that were just moved, which Confluence may still answer with.
 */
export class Placement {
  private before: ReadonlyMap<string, SpaceNode>;
  private docs!: MirrorDocs;
  private places!: Places;
  private fixed = new Map<string, string>();
  private folders = new Set<string>();
  private taken = new Set<string>();
  private unplaced = new Set<string>();
  private result = nothing();
  private hasMoved = false;
  private previousPaths: Map<string, string>;

  constructor(
    private readonly store: DocStore,
    private readonly links: PageLinks,
    private readonly record: MirrorRecord,
    private readonly docsRoot: string,
    private readonly stale: ReadonlyMap<string, string>,
    private readonly check: () => void,
    private readonly scope?: PullScope,
  ) {
    this.before = new Map(record.nodes.map((node) => [node.id, node]));
    this.previousPaths = new Map(Object.entries(record.previousPaths ?? {}));
  }

  async run(space: readonly SpaceNode[]): Promise<PlacedSpace> {
    // Moving one doc takes others along, so look again until everything is in its place.
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      this.hasMoved = false;
      this.fixed = new Map();
      this.folders = new Set();
      this.taken = new Set();
      this.unplaced = new Set();
      this.result = nothing();
      await this.look();
      for (const node of space) {
        this.check();
        if (this.scope && !this.scope.has(node.id)) {
          const previous = this.before.get(node.id);
          if (previous) this.result.nodes.push(previous);
          continue;
        }
        if (node.kind === "folder") await this.placeFolder(node);
        else if (this.docs.linked.has(node.id)) await this.placeDoc(node);
        else await this.placePage(node);
      }
      this.before = new Map(this.result.nodes.map((node) => [node.id, node]));
      if (!this.hasMoved) break;
    }
    if (this.previousPaths.size) this.result.previousPaths = Object.fromEntries(this.previousPaths);
    return this.result;
  }

  private async look(): Promise<void> {
    this.docs = await readDocs(this.store, this.links, { ...this.record, nodes: [...this.before.values()] });
    const sameFolder = ({ from, to }: { from: string; to: string }) => !this.scope || (this.scope.includes(from) && this.scope.includes(to));
    const here = this.scope ? this.docs.docs.filter(({ path }) => this.scope!.includes(path)) : this.docs.docs;
    const strays = this.docs.strayed.filter(sameFolder);
    const deferred = deferredLinks(this.scope?.folder ? undefined : Object.fromEntries(this.previousPaths), this.docs);
    if (await followRenames(this.store, this.links, strays, here, deferred)) {
      this.docs = await readDocs(this.store, this.links, this.record);
    }
    if (!this.scope?.folder) this.previousPaths.clear();
    else for (const { from, link, isGuess } of strays) {
      if (!isGuess && !link.isGuess && !from.startsWith(".galley/")) this.previousPaths.set(from, link.pageId);
    }
    this.arrange();
  }

  private arrange(): void {
    const added = this.result.nodes.filter(({ id }) => !this.before.has(id));
    this.places = new Places([...this.before.values(), ...added], this.docs, this.record.homeId, this.fixed, this.folders);
  }

  /** Gives a folder its place, with everything in it. Null when there is none for it. */
  private async placeFolder(node: SpaceNode): Promise<string | null> {
    const parent = this.places.folderFor(node.parentId);
    const current = this.places.folderFor(node.id);
    // Under something that is not visible from here, it goes to the top. Under something without a place, it has none either.
    if (parent === null && this.unplaced.has(node.parentId)) return this.leaveOut(node);
    const name = this.before.get(node.id)?.name ?? fileName(node.title);
    const isInPlace = current === posix.join(parent ?? "", name);
    const inside = current ? this.docs.docs.filter(({ path }) => path.startsWith(`${current}/`)).map(({ path }) => path) : [];
    let folder = current;
    try {
      if (!isInPlace) folder = this.freeName(parent ?? "", name, node.id, []);
      if (!isInPlace && inside.length) await this.move(new Map(inside.map((path) => [path, folder + path.slice(current!.length)])));
      if (node.kind === "folder" && folder && !inside.length && (!this.scope || this.scope.includes(folder + "/"))) {
        await this.store.ensureFolder(folder);
      }
    } catch (error: unknown) {
      if (!(error instanceof StoreError)) throw error;
      this.result.problems.push(`"${node.title}" was not ${current ? "moved" : "copied"}: ${error.message}`);
      folder = current;
    }
    if (folder === null) return this.leaveOut(node);
    this.fixed.set(node.id, folder);
    this.folders.add(node.id);
    this.result.nodes.push({ ...node, name: posix.basename(folder), parentId: parent === null ? "" : node.parentId });
    this.arrange();
    return folder;
  }

  private leaveOut(node: SpaceNode): null {
    this.unplaced.add(node.id);
    this.result.nodes.push(node);
    return null;
  }

  /** A page without a doc here. Until it has one, its place is kept like that of a folder. */
  private async placePage(node: SpaceNode): Promise<void> {
    const { id, title, version } = node;
    const deleted = this.docs.deleted.get(id);
    if (deleted) {
      this.result.nodes.push(node);
      const path = originOf(deleted.path);
      if (version > deleted.link.version) this.addConflict(id, path, title, "You deleted it here, but it changed in Confluence.");
      return;
    }
    const folder = await this.placeFolder(node);
    if (folder !== null) this.result.wanted.push({ id, title, path: `${folder}.md`, link: null });
  }

  private async placeDoc(node: SpaceNode): Promise<void> {
    const { id, title, version } = node;
    let doc = this.docs.linked.get(id)!;
    const here = this.places.parentOf(doc.path);
    const known = this.before.get(id)?.parentId ?? this.guessBase(doc, here, node.parentId);
    const folder = this.places.folderFor(node.parentId);
    const isLate = this.stale.has(id) && this.stale.get(id) === node.parentId;
    const movedHere = known !== undefined && this.places.isMove(known, here);
    const movedThere = known !== undefined && known !== node.parentId;
    let base = node.parentId;
    if (isLate) base = here;
    else if (folder === null) base = known ?? here; // What it is under is not visible from here.
    else if (movedHere && here !== node.parentId) {
      if (movedThere) this.addConflict(id, doc.path, title, "It was moved both here and in Confluence.", true);
      base = known;
    } else if (here !== node.parentId || (known === undefined && posix.dirname(doc.path) !== (folder || "."))) {
      try {
        doc = await this.moveUnder(doc, folder, title);
      } catch (error: unknown) {
        if (!(error instanceof StoreError)) throw error;
        // Seen as moved only in Confluence, so the next sync tries again.
        this.result.problems.push(`"${title}" could not follow its page: ${error.message}`);
        base = known ?? here;
      }
    }
    const reread = this.before.get(id)?.reread;
    this.result.nodes.push({ ...node, parentId: base, ...(reread === undefined ? {} : { reread }) });
    if (version <= doc.link.version) {
      if (doc.link.retryPictures && version === doc.link.version && !isEdited(doc)) {
        this.result.wanted.push({ id, title, path: doc.path, link: doc.link });
        return;
      }
      const lacksDiagrams = doc.link.isImported && !doc.link.diagrams && doc.link.lost?.some(isDrawioName);
      if (isEdited(doc) || (!lacksDiagrams && (doc.link.originals || reread === version))) return;
      this.result.rereads.add(id);
      this.result.wanted.push({ id, title, path: doc.path, link: { ...doc.link, version: -1 } }); // As if it were older.
      return;
    }
    if (isEdited(doc)) this.addConflict(id, doc.path, title, "It changed both here and in Confluence.");
    else this.result.wanted.push({ id, title, path: doc.path, link: doc.link });
  }

  /**
   * For a doc the mirror has not seen before, its page link may know what it was under. Undefined when nothing says that it
   * was moved here.
   */
  private guessBase({ link }: LinkedDoc, here: string, there: string): string | undefined {
    const { under, seenFrom } = link;
    // "Nothing above it" may have been noted from a smaller folder.
    if (under === undefined || (under === "" && seenFrom !== undefined && seenFrom !== this.docsRoot && seenFrom !== this.store.root)) return undefined;
    if (here === under || (!here.startsWith("new:") && this.places.nearestPage(here) === under)) return undefined;
    return this.places.nearestPage(there) === under ? there : under;
  }

  private async moveUnder(doc: LinkedDoc, parent: string, title: string): Promise<LinkedDoc> {
    const own = folderOf(doc.path);
    const below = own ? this.docs.docs.map(({ path }) => path).filter((path) => path.startsWith(`${own}/`) && path !== doc.path) : [];
    const name = posix.basename(doc.path) === "index.md" ? fileName(title) : posix.basename(own);
    const folder = this.freeName(parent, name, doc.link.pageId, [doc.path, ...below]);
    await this.move(new Map([[doc.path, `${folder}.md`], ...below.map((path) => [path, folder + path.slice(own.length)] as const)]));
    return this.docs.linked.get(doc.link.pageId)!;
  }

  private async move(moved: ReadonlyMap<string, string>): Promise<void> {
    this.check();
    for (const [from, to] of moved) {
      await this.scope?.check(this.store, from);
      await this.scope?.check(this.store, to);
    }
    this.hasMoved = true;
    try {
      await moveDocs(this.store, this.links, moved, this.scope?.includes);
      if (this.scope?.folder) {
        for (const [id, doc] of this.docs.linked) {
          if (moved.has(doc.path) && !doc.link.isGuess) this.previousPaths.set(doc.path, id);
        }
      }
    } finally {
      await this.look();
    }
  }

  /** A name that no other doc or folder in `parent` has. Pages with the same file name get their number added. */
  private freeName(parent: string, wanted: string, id: string, moving: readonly string[]): string {
    const root = this.store.root;
    const name = posix.basename(shortened(root, posix.join(parent, wanted), id));
    const others = this.docs.docs.map(({ path }) => path).filter((path) => !moving.includes(path));
    const folders = [...this.places.folderPaths()].filter(([, owner]) => owner !== id).map(([folder]) => foldCase(folder));
    const isFree = (folder: string): boolean => {
      const [file, inside] = [foldCase(`${folder}.md`), foldCase(`${folder}/`)];
      const isUsed = others.some((path) => foldCase(path) === file || (moving.length > 0 && foldCase(path).startsWith(inside)));
      return isDocPath(`${folder}.md`) && posix.basename(folder) !== "index" && !isUsed && !folders.includes(foldCase(folder)) && !this.taken.has(foldCase(folder));
    };
    const plain = posix.join(parent, name);
    const folder = [plain, ...["", "-2", "-3", "-4"].map((more) => `${plain}-${id}${more}`)].find(isFree);
    if (!fitsPath(root, folder ?? plain)) throw new StoreError("invalid", TOO_LONG);
    if (!folder) throw new StoreError("exists", `"${plain}.md" already exists.`);
    this.taken.add(foldCase(folder));
    return folder;
  }

  private addConflict(pageId: string, path: string, title: string, reason: string, isMoved = false): void {
    const before = this.result.conflicts.find((conflict) => conflict.pageId === pageId);
    if (before) before.reason += ` ${reason}`;
    else this.result.conflicts.push({ pageId, path, title, reason, isMoved });
  }
}
