import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, posix, relative, sep } from "node:path";
import { StoreError } from "../server/store.js";
import { type Claim, endClaim, isAlive, newClaim } from "./claims.js";
import type { Attachment } from "./client.js";
import { configFolder } from "./config-folder.js";
import type { SavedDiagram } from "./drawio.js";
import type { FormerPage } from "./fresh-links.js";
import { withConfigLock } from "./moves-lock.js";
import { type Originals, pack, unpack } from "./originals.js";

/** A new page that is taking the place of an old one. Kept until the new one has the title. */
export interface Replacement {
  from: string;
  fromUrl: string;
  /** Version of the old page that was copied. */
  version: number;
  /** Empty while it is not known whether the new page was made. */
  to: string;
  /** What the new page is called until the old one is out of the way. */
  temporary: string;
  title: string;
  /** The local heading when the copy was made. A heading edited since then can supply a new title. */
  docTitle?: string;
  /** The first paragraph of the placeholder has this unique id, in case the create response never arrives. */
  marker?: string;
  /** Files of the old page that are on the new one, as they were when they were copied. */
  copied?: Attachment[];
  /** Their counterparts on the new page, for checking them again before the source goes. */
  copies?: Attachment[];
  /** Id of the classification that the new page has from its space or from Galley. Any other was chosen by somebody. */
  level?: string;
  /** A version acknowledged by Confluence, and a write whose answer may have been lost. */
  confirmed?: number;
  pending?: { version: number; bodyHash: string };
  /** What Confluence did not take for the new page. */
  refused?: string[];
}

/** The verified root of an import into My docs. Its path is relative to this workspace. */
export interface ImportedFolder {
  root: string;
  id: string;
  spaceKey: string;
  title: string;
  path: string;
}

/** Which Confluence page a doc became. */
export interface PageLink {
  pageId: string;
  spaceId: string;
  site: string;
  url: string;
  /** Page version Galley wrote last. A higher one in Confluence means somebody edited the page there. */
  version: number;
  /** Hash of the Markdown that was fully published. Empty while a publish is unfinished. */
  hash: string;
  /** Only explicit imports and local copies remember an original. Detached copies are never published by a push. */
  source?: { accountId: string; title: string; trail: string[]; detached: boolean; reviewOnly?: true; folder?: ImportedFolder };
  /** What the page has that this doc could not hold when it was imported. Publishing would delete it. */
  lost?: string[];
  /** Names the file with the blocks of the page as Confluence has them. Missing for pages linked before Galley kept those. */
  originals?: string;
  /** Whether the originals have picture hashes to compare. Unknown on older links. */
  hasPictures?: boolean;
  /** An image download failed. Refresh the untouched copy again even if the page version stays the same. */
  retryPictures?: true;
  /** The draw.io diagrams of the page, with full paths. Missing when Galley never looked for them. */
  diagrams?: SavedDiagram[];
  /** The page holds everything the doc does, so a newer import may replace it. */
  isImported?: boolean;
  /** The page of the doc above this one when both last matched. Empty for none. A different one means the doc was moved. */
  under?: string;
  /** The folder Galley had open when it noted `under`. From another folder, "none" may only mean "outside this folder". */
  seenFrom?: string;
  /** While its page is being replaced. The doc has the old page until the new one is complete. */
  replacement?: Replacement | undefined;
  /** Pages this doc had before. The text can still have their addresses, which publishing changes. */
  former?: FormerPage[];
  /** True when only the title and some text say that this doc is the page. A person has to agree before it is replaced. */
  isGuess?: boolean;
  /** How many links to other docs the page is missing, because those were not pages yet. */
  unlinked?: number;
}
export type Links = Record<string, PageLink>;
/** A doc that came into the copy of a space through Galley. It is a new page, even when an old one has the same title. */
interface Added {
  isAdded: true;
  /** The deleted page it is put back from. A new page still gets the parts of it that only Confluence can show. */
  was?: PageLink;
}
type Entry = PageLink | Added;
type Entries = Record<string, Entry>;

const isLink = (entry: Entry | undefined): entry is PageLink => entry !== undefined && !("isAdded" in entry);
const originalsOf = (entries: Entries): (string | undefined)[] => Object.values(entries).map((entry) => (isLink(entry) ? entry : entry.was)?.originals);

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

/** The file only says who is at work, so a damaged one counts as nobody. */
function readClaims(text: string): Record<string, Claim> {
  try {
    const data: unknown = JSON.parse(text);
    if (typeof data !== "object" || data === null) return {};
    return Object.fromEntries(Object.entries(data as Record<string, Partial<Claim> | null>).filter((entry): entry is [string, Claim] => typeof entry[1]?.id === "string" && typeof entry[1].pid === "number" && typeof entry[1].startedAt === "number"));
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}

/**
 * Kept in the user's config folder, by absolute file path. It decides which page gets overwritten, so it must not sit
 * among the docs, where any agent could change it.
 */
export class PageLinks {
  private readonly folder = configFolder();
  private readonly file = join(this.folder, "pages.json");
  private readonly originalsFolder = join(this.folder, "originals");
  private readonly busyFile = join(this.folder, "busy.json");

  /** `root` is the real path of the docs folder. */
  constructor(private readonly root: string, private readonly view: "ordinary" | "sources" | "inclusive" = "ordinary") {}

  private visible(link: PageLink): boolean {
    if (this.view === "inclusive") return true;
    return this.view === "sources" ? !!link.source : !link.source?.detached;
  }

  /** The links of docs in this folder, by path relative to it. */
  async all(): Promise<Links> {
    return this.inside(await this.read());
  }

  /** Docs that `add` was called for, and that have no page yet. */
  async added(): Promise<ReadonlySet<string>> {
    const added = Object.entries(await this.read()).filter(([, entry]) => !isLink(entry));
    return new Set(added.map(([file]) => relative(this.root, file).split(sep).join("/")));
  }

  /** Forgets the page this doc had, and makes sure that no other one is taken for its page. */
  add(path: string): Promise<void> {
    return this.change((links) => ({ ...links, [this.key(path)]: { isAdded: true } }));
  }

  /** Like `add`, for a doc whose page was deleted. False when the doc has another link by now. */
  async putBack(path: string, seen: PageLink): Promise<boolean> {
    let done = false;
    await this.change((links) => {
      if (JSON.stringify(links[this.key(path)]) !== JSON.stringify(seen)) return links;
      done = true;
      return { ...links, [this.key(path)]: { isAdded: true, was: seen } };
    });
    return done;
  }

  /** The deleted page this doc is put back from, until it has its new one. */
  async deletedPage(path: string): Promise<PageLink | null> {
    const entry = (await this.read())[this.key(path)];
    return entry && !isLink(entry) ? (entry.was ?? null) : null;
  }

  private inside(links: Entries): Links {
    const inside = Object.entries(links).flatMap(([file, link]) => (isLink(link) && this.visible(link) ? [[file, link] as const] : [])).map(([file, link]) => [relative(this.root, file).split(sep).join("/"), link] as const);
    return Object.fromEntries(inside.filter(([path]) => !path.startsWith("../")));
  }

  /** The doc that already has this page, wherever it is on this computer. Links of deleted files do not count. */
  async ownerOf(site: string, pageId: string, except: string): Promise<string | null> {
    const own = this.key(except);
    for (const [file, link] of Object.entries(await this.read())) {
      if (!isLink(link) || !this.visible(link) || file === own || link.site !== site || link.pageId !== pageId) continue;
      if (file.split(sep).includes(".galley")) continue; // In the trash.
      if (!(await stat(file).then(() => true, () => false))) continue;
      const path = relative(this.root, file).split(sep).join("/");
      return path.startsWith("../") ? file : path;
    }
    return null;
  }

  /** Null when there are none, or they are damaged. Then nobody knows what the page would lose, except for `lost`. */
  async originals({ originals: id }: PageLink): Promise<Originals | null> {
    if (!id || !/^[0-9a-f]{64}$/.test(id)) return null;
    try {
      return unpack(id, await readFile(this.originalsFile(id), "utf8"));
    } catch (error: unknown) {
      if (hasCode(error, "ENOENT")) return null;
      throw error;
    }
  }

  /** Only one Galley at a time works on the page of a doc. Null when another one does. */
  claim(path: string): Promise<(() => Promise<void>) | null> {
    return this.claimKey(this.key(path));
  }

  /** Copies in different folders share a remote target. Document claims always use absolute paths. */
  claimPage(site: string, pageId: string): Promise<(() => Promise<void>) | null> {
    return this.claimKey(`@page/${encodeURIComponent(site)}/${encodeURIComponent(pageId)}`);
  }

  /** A replacement can stop and resume in another workspace, on either side of the handoff. */
  async hasOtherReplacement(path: string, source: PageLink): Promise<boolean> {
    const own = this.key(path);
    const ids = new Set([source.pageId, source.replacement?.from, source.replacement?.to].filter(Boolean));
    return Object.entries(await this.read()).some(([file, link]) => {
      if (file === own || !isLink(link) || link.site !== source.site || !link.replacement) return false;
      return ids.has(link.pageId) || ids.has(link.replacement.from) || ids.has(link.replacement.to);
    });
  }

  private async claimKey(key: string): Promise<(() => Promise<void>) | null> {
    const claim = newClaim();
    const isMine = await this.changeBusy((claims) => (claims[key] && isAlive(claims[key]) ? claims : { ...claims, [key]: claim }), claim);
    if (!isMine) return null;
    return async () => {
      endClaim(claim);
      await this.changeBusy((claims) => {
        if (claims[key]?.id !== claim.id) return claims;
        const { [key]: _, ...rest } = claims;
        return rest;
      }, claim);
    };
  }

  /** Says whether the claim is in the list afterwards. Claims of Galleys that crashed go. */
  private async changeBusy(update: (claims: Record<string, Claim>) => Record<string, Claim>, { id }: Claim): Promise<boolean> {
    return withConfigLock("pages", async () => {
      const claims = await readFile(this.busyFile, "utf8").then(readClaims, (error: unknown) => {
        if (hasCode(error, "ENOENT")) return {};
        throw error;
      });
      const after = update(Object.fromEntries(Object.entries(claims).filter(([, one]) => isAlive(one))));
      await this.replace(this.busyFile, JSON.stringify(after));
      return Object.values(after).some((one) => one.id === id);
    }, this.folder);
  }

  /** `originals` are saved together with the link. Without them the link keeps the ones it names. */
  async set(path: string, page: PageLink, originals?: Originals): Promise<void> {
    await this.write(path, page, originals);
  }

  /** Like `set`, but only while the doc still has the link that was `seen`. Null requires an unused path. */
  swap(path: string, seen: PageLink | null, page: PageLink, originals?: Originals): Promise<PageLink | null> {
    return this.write(path, page, originals, seen);
  }

  private async write(path: string, page: PageLink, originals?: Originals, seen?: PageLink | null): Promise<PageLink | null> {
    const saved = originals ? pack(originals) : null;
    const link = saved && originals ? { ...page, originals: saved.id, hasPictures: Object.values(originals.targets).some((target) => target.startsWith("picture:")) } : page;
    let written: PageLink | null = null;
    await this.change((links) => {
      const existing = links[this.key(path)];
      if (seen !== undefined && JSON.stringify(existing ?? null) !== JSON.stringify(seen)) return links;
      const before = isLink(existing) ? existing : undefined;
      const sameSpace = before?.site === link.site && before.spaceId === link.spaceId;
      const samePage = sameSpace && before.pageId === link.pageId;
      const handoff = sameSpace && seen && before.replacement?.from === before.pageId && before.replacement.to === link.pageId;
      if (before?.replacement && !samePage && !handoff) throw new StoreError("conflict", "Finish or cancel the replacement before changing its page.");
      if (before?.source && link.source && ((!samePage && !handoff) || before.source.accountId !== link.source.accountId)) {
        throw new StoreError("conflict", "This document already has a different original. Check its source before continuing.");
      }
      const origin = link.source ?? (samePage || handoff ? before?.source : undefined);
      // A page refresh or replacement may update the trail. It must preserve the folder and individual review.
      const folder = origin?.folder ?? before?.source?.folder;
      const source = origin && (folder || before?.source?.reviewOnly)
        ? { ...origin, ...(folder ? { folder } : {}), reviewOnly: true as const }
        : origin;
      // Only a push moves pages, so publishing a doc that was moved here must not make it look as if its page moved too.
      const known = samePage ? before : { under: findParent(path, this.inside(links))?.link.pageId ?? "", seenFrom: this.root };
      // An update in between must not lose sight of the new page.
      const replacement = samePage && before.replacement && (!seen || !("replacement" in link)) ? before.replacement : link.replacement;
      const { under, seenFrom } = link.under === undefined ? known : link;
      const diagrams = link.diagrams ?? (samePage ? before.diagrams : undefined);
      const former = link.former ?? (samePage ? before.former : undefined);
      const next: PageLink = { ...link, replacement, ...(source ? { source } : {}), ...(former ? { former } : {}), ...(under === undefined ? {} : { under }), ...(seenFrom === undefined ? {} : { seenFrom }), ...(diagrams ? { diagrams } : {}) };
      written = JSON.parse(JSON.stringify(next)) as PageLink;
      return { ...links, [this.key(path)]: next };
    }, saved);
    return written;
  }

  /** The mirror keeps its old document hash and pictures until it has read the new page. Its children
   * remember the same place, now under the new id. Change them together, including across a restart. */
  async handoffMirror(path: string, seen: PageLink, target: PageLink): Promise<boolean> {
    if (seen.source || seen.isGuess || seen.replacement || target.isGuess || !target.pageId || target.pageId === seen.pageId) return false;
    if (target.site !== seen.site || target.spaceId !== seen.spaceId || target.former?.at(-1)?.id !== seen.pageId) return false;
    let done = false;
    await this.change((links) => {
      const key = this.key(path);
      if (JSON.stringify(links[key]) !== JSON.stringify(seen)) return links;
      const next: Entries = { ...links, [key]: { ...seen, pageId: target.pageId, url: target.url, version: 0, former: target.former } };
      for (const [other, link] of Object.entries(this.inside(links))) {
        if (other === path || link.site !== seen.site || link.spaceId !== seen.spaceId) continue;
        if (link.pageId === seen.pageId || link.pageId === target.pageId) return links;
        if (link.under === seen.pageId && !link.source && !link.replacement) next[this.key(other)] = { ...link, under: target.pageId };
      }
      done = true;
      return next;
    });
    return done;
  }

  /** Notes that the page is now below this one. Empty for the top of its space. */
  placeUnder(path: string, under: string): Promise<void> {
    return this.change((links) => {
      const link = links[this.key(path)];
      return isLink(link) ? { ...links, [this.key(path)]: { ...link, under, seenFrom: this.root } } : links;
    });
  }

  /** The pages this whole folder belongs under, nearest first, when it is part of a bigger folder of docs. */
  async above(site: string): Promise<PageLink[]> {
    const links = await this.read();
    const candidates = [`${this.root}.md`];
    for (let folder = dirname(this.root); folder !== dirname(folder); folder = dirname(folder)) candidates.push(`${folder}.md`, join(folder, "index.md"));
    return candidates.map((file) => links[file]).filter(isLink).filter((link) => this.visible(link) && link.site === site);
  }

  /** After first sync a page has one owner in the mirror. It is no longer a My docs import. */
  async adopt(path: string, seen: PageLink): Promise<void> {
    await this.change((links) => {
      const key = this.key(path);
      if (JSON.stringify(links[key]) !== JSON.stringify(seen)) throw new StoreError("conflict", "An imported page changed. Try syncing again.");
      const { source: _, ...page } = seen;
      return { ...links, [key]: page };
    });
  }

  /** `isGuess` marks the link until the doc is published. */
  move(from: string, to: string, isGuess = false): Promise<void> {
    if (from === to) return Promise.resolve();
    return this.change((links) => {
      // A link left behind by an earlier file with this name must not hand its page to the doc that moves in.
      const { [this.key(from)]: link, [this.key(to)]: stale, ...rest } = links;
      if (link) return { ...rest, [this.key(to)]: isGuess && isLink(link) ? { ...link, isGuess } : link };
      return stale ? rest : links;
    });
  }

  /** At apply time, neither an intervening move nor a new owner can be overwritten. */
  async moveIf(from: string, to: string, seen: PageLink, isGuess: boolean): Promise<boolean> {
    let moved = false;
    await this.change((links) => {
      if (links[this.key(to)] || JSON.stringify(links[this.key(from)]) !== JSON.stringify(seen)) return links;
      const { [this.key(from)]: _, ...rest } = links;
      moved = true;
      return { ...rest, [this.key(to)]: isGuess ? { ...seen, isGuess } : seen };
    });
    return moved;
  }

  remove(path: string, seen?: PageLink): Promise<void> {
    const key = this.key(path);
    return this.change((links) => {
      const { [key]: removed, ...rest } = links;
      if (seen && JSON.stringify(removed) !== JSON.stringify(seen)) return links;
      return removed ? rest : links;
    });
  }

  private key(path: string): string {
    return join(this.root, ...path.split("/"));
  }

  private originalsFile(id: string): string {
    return join(this.originalsFolder, `${id}.json`);
  }

  private async read(): Promise<Entries> {
    try {
      const data: unknown = JSON.parse(await readFile(this.file, "utf8"));
      return typeof data === "object" && data !== null ? (data as Entries) : {};
    } catch (error: unknown) {
      if (hasCode(error, "ENOENT")) return {};
      // Treating a damaged file as empty would publish every doc a second time.
      throw new Error(`Could not read ${this.file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async change(update: (links: Entries) => Entries, saved: { id: string; text: string } | null = null): Promise<void> {
    return withConfigLock("pages", async () => {
      const before = await this.read();
      const after = update(before);
      if (after === before) return;
      // First, so a link never names a file that is not there.
      if (saved) {
        await mkdir(this.originalsFolder, { recursive: true, mode: 0o700 });
        await this.replace(this.originalsFile(saved.id), saved.text);
      }
      await this.replace(this.file, `${JSON.stringify(after, null, 2)}\n`);
      await this.forgetUnused(before, after);
    }, this.folder);
  }

  private async replace(file: string, text: string): Promise<void> {
    const temporary = join(this.folder, `.pages-${randomUUID()}.tmp`);
    await writeFile(temporary, text, { mode: 0o600 });
    await rename(temporary, file);
  }

  /** Runs while the lock is held, so another Galley cannot be about to use one of these files. */
  private async forgetUnused(before: Entries, after: Entries): Promise<void> {
    const used = new Set(originalsOf(after));
    if (originalsOf(before).every((id) => used.has(id))) return;
    const files = await readdir(this.originalsFolder).catch((error: unknown) => {
      if (hasCode(error, "ENOENT")) return [];
      throw error;
    });
    for (const file of files) if (!used.has(file.replace(/\.json$/, ""))) await rm(join(this.originalsFolder, file), { force: true });
  }
}

/**
 * Folders mirror the page tree: `plans.md` or `plans/index.md` is the parent page of everything in `plans/`.
 * Returns the nearest one that is already published.
 */
export function findParent(path: string, links: Links): { path: string; link: PageLink } | null {
  for (let folder = posix.dirname(path); folder !== "."; folder = posix.dirname(folder)) {
    for (const candidate of [`${folder}.md`, `${folder}/index.md`]) {
      const link = links[candidate];
      if (link && candidate !== path) return { path: candidate, link };
    }
  }
  return null;
}
