import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, posix, relative, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { configFolder } from "./config-folder.js";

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
  /** What the page has that this doc could not hold when it was imported. Publishing would delete it. */
  lost?: string[];
  /** The doc is exactly what an import wrote, so a newer import may replace it. */
  isImported?: boolean;
  /** The page of the doc above this one when both last matched. Empty for none. A different one means the doc was moved. */
  under?: string;
  /** The folder Galley had open when it noted `under`. From another folder, "none" may only mean "outside this folder". */
  seenFrom?: string;
  /** How many links to other docs the page is missing, because those were not pages yet. */
  unlinked?: number;
}
export type Links = Record<string, PageLink>;

const LOCK_ATTEMPTS = 100;
const LOCK_WAIT_MS = 50;
const STALE_LOCK_MS = 10_000;

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

/**
 * Kept in the user's config folder, by absolute file path. It decides which page gets overwritten, so it must not sit
 * among the docs, where any agent could change it.
 */
export class PageLinks {
  private readonly folder = configFolder();
  private readonly file = join(this.folder, "pages.json");
  private readonly lock = join(this.folder, "pages.lock");

  /** `root` is the real path of the docs folder. */
  constructor(private readonly root: string) {}

  /** The links of docs in this folder, by path relative to it. */
  async all(): Promise<Links> {
    return this.inside(await this.read());
  }

  private inside(links: Links): Links {
    const inside = Object.entries(links).map(([file, link]) => [relative(this.root, file).split(sep).join("/"), link] as const);
    return Object.fromEntries(inside.filter(([path]) => !path.startsWith("../")));
  }

  /** The doc that already has this page, wherever it is on this computer. Links of deleted files do not count. */
  async ownerOf(site: string, pageId: string, except: string): Promise<string | null> {
    const own = this.key(except);
    for (const [file, link] of Object.entries(await this.read())) {
      if (file === own || link.site !== site || link.pageId !== pageId) continue;
      if (file.split(sep).includes(".galley")) continue; // In the trash.
      if (!(await stat(file).then(() => true, () => false))) continue;
      const path = relative(this.root, file).split(sep).join("/");
      return path.startsWith("../") ? file : path;
    }
    return null;
  }

  set(path: string, link: PageLink): Promise<void> {
    return this.change((links) => {
      const before = links[this.key(path)];
      // Only a push moves pages, so publishing a doc that was moved here must not make it look as if its page moved too.
      const known = before?.pageId === link.pageId ? before : { under: findParent(path, this.inside(links))?.link.pageId ?? "", seenFrom: this.root };
      const { under, seenFrom } = link.under === undefined ? known : link;
      return { ...links, [this.key(path)]: { ...link, ...(under === undefined ? {} : { under }), ...(seenFrom === undefined ? {} : { seenFrom }) } };
    });
  }

  /** Notes that the page is now below this one. Empty for the top of its space. */
  placeUnder(path: string, under: string): Promise<void> {
    return this.change((links) => {
      const link = links[this.key(path)];
      return link ? { ...links, [this.key(path)]: { ...link, under, seenFrom: this.root } } : links;
    });
  }

  /** The pages this whole folder belongs under, nearest first, when it is part of a bigger folder of docs. */
  async above(site: string): Promise<PageLink[]> {
    const links = await this.read();
    const candidates = [`${this.root}.md`];
    for (let folder = dirname(this.root); folder !== dirname(folder); folder = dirname(folder)) candidates.push(`${folder}.md`, join(folder, "index.md"));
    return candidates.flatMap((file) => (links[file]?.site === site ? [links[file]] : []));
  }

  move(from: string, to: string): Promise<void> {
    if (from === to) return Promise.resolve();
    return this.change((links) => {
      // A link left behind by an earlier file with this name must not hand its page to the doc that moves in.
      const { [this.key(from)]: link, [this.key(to)]: stale, ...rest } = links;
      if (link) return { ...rest, [this.key(to)]: link };
      return stale ? rest : links;
    });
  }

  remove(path: string): Promise<void> {
    const key = this.key(path);
    return this.change((links) => {
      const { [key]: removed, ...rest } = links;
      return removed ? rest : links;
    });
  }

  private key(path: string): string {
    return join(this.root, ...path.split("/"));
  }

  private async read(): Promise<Links> {
    try {
      const data: unknown = JSON.parse(await readFile(this.file, "utf8"));
      return typeof data === "object" && data !== null ? (data as Links) : {};
    } catch (error: unknown) {
      if (hasCode(error, "ENOENT")) return {};
      // Treating a damaged file as empty would publish every doc a second time.
      throw new Error(`Could not read ${this.file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async change(update: (links: Links) => Links): Promise<void> {
    await mkdir(this.folder, { recursive: true, mode: 0o700 });
    await this.acquire();
    try {
      const before = await this.read();
      const after = update(before);
      if (after === before) return;
      const temporary = join(this.folder, `.pages-${randomUUID()}.tmp`);
      await writeFile(temporary, `${JSON.stringify(after, null, 2)}\n`, { mode: 0o600 });
      await rename(temporary, this.file);
    } finally {
      await rm(this.lock, { recursive: true, force: true });
    }
  }

  /** The app and the command line can publish at the same time. Creating a folder is an atomic lock on every system. */
  private async acquire(): Promise<void> {
    for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt += 1) {
      try {
        await mkdir(this.lock);
        return;
      } catch (error: unknown) {
        if (!hasCode(error, "EEXIST")) throw error;
      }
      const age = await stat(this.lock).then((info) => Date.now() - info.mtimeMs, () => 0);
      if (age > STALE_LOCK_MS) await rm(this.lock, { recursive: true, force: true });
      else await sleep(LOCK_WAIT_MS);
    }
    throw new Error(`Another Galley is holding ${this.lock}. Close it, or delete that folder if none is running.`);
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
