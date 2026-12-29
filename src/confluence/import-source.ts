import { type ConfluenceClient, ConfluenceError, type Page } from "./client.js";
import type { ImportedFolder, PageLink } from "./links.js";

interface FolderSource {
  folder: ImportedFolder;
  trails: ReadonlyMap<string, string[]>;
}

/** A page can be readable even when some of its parents are hidden. The trail is for display only. */
async function available<T>(request: Promise<T>): Promise<T | null> {
  try {
    return await request;
  } catch (error: unknown) {
    if (error instanceof ConfluenceError || error instanceof SyntaxError) return null;
    throw error;
  }
}

/** One import shares space names and parent trails. Importing a whole tree need not look up every page again. */
export class ImportSources {
  private readonly spaces = new Map<string, string>();
  private readonly trails = new Map<string, string[]>();

  constructor(private readonly client: ConfluenceClient, readonly accountId: string, private readonly detached: boolean, readonly scope?: FolderSource) {}

  inFolder(scope: FolderSource): ImportSources {
    return new ImportSources(this.client, this.accountId, this.detached, scope);
  }

  async forPage(page: Page): Promise<NonNullable<PageLink["source"]>> {
    const { id, title, spaceId, parentId } = page;
    if (this.scope) {
      const trail = this.scope.trails.get(id);
      if (!trail) throw new ConfluenceError(409, "This page is no longer in the imported folder.");
      return { accountId: this.accountId, title, trail, detached: this.detached, reviewOnly: true, folder: this.scope.folder };
    }
    let space = this.spaces.get(spaceId);
    if (!space) {
      const key = /\/spaces\/([^/]+)/.exec(page.url)?.[1];
      space = (await available(this.client.space(spaceId)))?.name || key || spaceId;
      this.spaces.set(spaceId, space);
    }
    const parents = parentId ? this.trails.get(spaceId + "/" + parentId) ?? await this.parents(page) : [];
    this.trails.set(spaceId + "/" + id, [...parents, title]);
    return { accountId: this.accountId, title, trail: [space, ...parents], detached: this.detached };
  }

  private async parents(page: Page): Promise<string[]> {
    const chain = await available(this.client.ancestors("page", page.id));
    if (!chain || chain.at(-1)?.id !== page.parentId) return [];
    let trail: string[] = [];
    for (const { id, type } of chain) {
      const key = page.spaceId + "/" + id;
      const known = this.trails.get(key);
      if (known) {
        trail = known;
        continue;
      }
      const parent = type === "page" ? await available(this.client.page(id)) : await available(this.client.container(type, id, page.spaceId));
      if (!parent || parent.id !== id || ("spaceId" in parent && parent.spaceId !== page.spaceId)) continue;
      trail = [...trail, parent.title];
      this.trails.set(key, trail);
    }
    return trail;
  }
}
