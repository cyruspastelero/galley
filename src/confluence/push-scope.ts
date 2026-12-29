import { StoreError } from "../server/store.js";
import type { ConfluenceClient, Page } from "./client.js";
import type { PageLink } from "./links.js";
import { type MirrorDocs, originOf, type Places } from "./mirror-docs.js";
import type { MirrorRecord } from "./mirrors.js";
import { PublishError } from "./publish.js";

/** The document for a folder is either beside the folder or its index. */
export function selected(path: string, scope?: string | null): boolean {
  if (scope == null) return true;
  const original = originOf(path);
  return original === `${scope}.md` || original.startsWith(`${scope}/`);
}

export async function checkScope(client: ConfluenceClient, record: MirrorRecord | null, scope: string | null, spaceId: string | null): Promise<void> {
  if (!record?.isReady) throw new PublishError("no-mirror", "Bulk sync needs a copy of your personal space.");
  if (scope !== null && (typeof scope !== "string" || /[\\\p{Cc}]/u.test(scope) || scope.split("/").some((part) => !part || part.startsWith(".") || part === "node_modules"))) {
    throw new StoreError("invalid", "Choose a folder in the copy of your personal space.");
  }
  if (spaceId !== null && spaceId !== record.spaceId) throw new PublishError("wrong-space", "This is not the space this folder copies.");
  if ((await client.me()).accountId !== record.accountId) throw new PublishError("wrong-account", "Connect the account that made this copy.");
  const key = await client.personalSpace();
  if (!key || (await client.spaceByKey(key))?.id !== record.spaceId) throw new PublishError("wrong-space", "This folder no longer copies your personal space.");
}

const CROSSES = "This move crosses the selected folder. Review the whole personal space to include both places.";

/** Restrict a bulk push by both the local paths and the page tree, which may have moved independently. */
export class PushScope {
  private readonly inside = new Set<string>();
  private readonly roots = new Set<string>();
  private readonly parents: Map<string, string>;
  private readonly conflicts: Map<string, string>;

  constructor(
    private readonly record: MirrorRecord,
    private readonly scope: string | null,
    docs: MirrorDocs,
    places: Places,
  ) {
    this.parents = new Map(record.nodes.map(({ id, parentId }) => [id, parentId]));
    this.conflicts = new Map(record.conflicts.map(({ pageId, reason }) => [pageId, reason]));
    const mark = (path: string, id: string): void => {
      if (!selected(path, scope)) return;
      this.inside.add(id);
      const original = originOf(path);
      if (original === `${scope}.md` || original === `${scope}/index.md`) this.roots.add(id);
    };
    for (const [id, { path }] of docs.linked) mark(path, id);
    for (const [id, { path }] of docs.deleted) mark(path, id);
    for (const [folder, id] of places.folderPaths()) mark(`${folder}.md`, id);
  }

  /** True when this was in the subtree at the last sync, even if a pull has already recorded its new file name. */
  private wasInside(id: string): boolean {
    if (this.scope === null || !this.roots.size) return true;
    const seen = new Set<string>();
    for (let next = id; next && !seen.has(next); next = this.parents.get(next) ?? "") {
      if (this.roots.has(next)) return true;
      seen.add(next);
    }
    return false;
  }

  problem(link: PageLink, from: string | null): string {
    if (link.site !== this.record.site || link.spaceId !== this.record.spaceId) return "This page belongs to a different site or space.";
    if ((from && !selected(from, this.scope)) || (this.parents.has(link.pageId) && !this.wasInside(link.pageId))) return CROSSES;
    if (link.replacement) return "Finish or cancel the replacement of this page first.";
    return this.conflicts.get(link.pageId) ?? "";
  }

  /** A page can leave a branch without its version changing, also when its parent was moved. */
  async locationProblem(client: ConfluenceClient, page: Page): Promise<string> {
    if (this.scope === null || this.roots.has(page.id)) return "";
    if (!this.roots.size) return this.parents.has(page.id) && this.parents.get(page.id) !== (page.parentId ?? "") ? CROSSES : "";
    if (page.parentId && this.roots.has(page.parentId)) return "";
    const ancestors = await client.ancestors("page", page.id);
    return ancestors.some(({ id }) => this.roots.has(id)) ? "" : CROSSES;
  }

  /** A move carries every page below it. A child that is not in the selected docs must stay put. */
  async moveProblem(client: ConfluenceClient, page: Page, parentPath: string | null, parentId: string | null): Promise<string> {
    if (this.scope !== null) {
      if (parentPath ? !selected(parentPath, this.scope) : !parentId || !this.inside.has(parentId)) return CROSSES;
      if ((page.parentId && !this.inside.has(page.parentId)) || await this.locationProblem(client, page)) return CROSSES;
    }
    const pending: { id: string; kind: "pages" | "folders" }[] = [{ id: page.id, kind: "pages" }];
    const seen = new Set<string>();
    for (const { id, kind } of pending) {
      if (seen.has(id)) return "Confluence returned a loop in the page tree. Sync and review again.";
      seen.add(id);
      for (const child of await client.children(kind, id)) {
        if (!this.inside.has(child.id) || this.conflicts.has(child.id) || (child.type !== "page" && child.type !== "folder")) {
          return `Moving this page would also move "${child.title}", which is not ready to sync in this selection. Review the whole personal space.`;
        }
        pending.push({ id: child.id, kind: child.type === "folder" ? "folders" : "pages" });
      }
    }
    return "";
  }
}
