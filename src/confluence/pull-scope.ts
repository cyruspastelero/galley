import { join } from "node:path";
import { type DocStore, StoreError } from "../server/store.js";
import { type MirrorDocs, Places } from "./mirror-docs.js";
import type { MirrorRecord } from "./mirrors.js";
import { selected } from "./push-scope.js";
import type { SpaceNode } from "./space-tree.js";

/** Keep the rest of the last successful listing intact. Out-of-scope changes still need to be seen on the next sync. */
export class PullScope {
  private readonly ids = new Set<string>();

  constructor(readonly folder: string | null, docs: MirrorDocs, record: MirrorRecord, listed: SpaceNode[]) {
    if (folder === null) return;
    const crosses = () => new StoreError("conflict", "A page moved across this folder. Check the whole personal space to include both places.");
    if (docs.strayed.some(({ from, to }) => this.includes(from) !== this.includes(to))) throw crosses();
    const places = new Places(record.nodes, docs, record.homeId);
    for (const [id, { path }] of docs.linked) if (this.includes(path)) this.ids.add(id);
    for (const [id, { path }] of docs.deleted) if (this.includes(path)) this.ids.add(id);
    for (const [path, id] of places.folderPaths()) if (this.includes(path + ".md")) this.ids.add(id);
    if (!this.ids.size && !docs.docs.some(({ path }) => this.includes(path))) {
      throw new StoreError("invalid", "That folder is no longer in your personal space. Choose another folder.");
    }

    // Galley may already have moved the page link. Its last agreed parent still says where the move started.
    const known = new Map(record.nodes.map(({ id, parentId }) => [id, parentId]));
    for (const [id, { path }] of docs.linked) {
      const before = known.get(id);
      const now = places.parentOf(path);
      if (before === undefined || !places.isMove(before, now)) continue;
      const underSelection = now.startsWith("new:") ? this.includes(now.slice(4)) : this.has(now);
      if (this.has(before) !== underSelection) throw crosses();
    }

    // The listing is parents first. New pages inside a selected branch belong there too.
    for (const { id, parentId } of listed) {
      if (!known.has(id)) {
        if (this.has(parentId) && !docs.linked.has(id) && !docs.deleted.has(id)) this.ids.add(id);
      } else if (known.get(id) !== parentId && this.has(id) !== this.has(parentId)) {
        throw new StoreError("conflict", "A page moved across this folder in Confluence. Check the whole personal space to include both places.");
      }
    }
  }

  includes = (path: string): boolean => selected(path, this.folder);
  has = (id: string): boolean => this.folder === null || this.ids.has(id);

  async check(store: DocStore, path: string): Promise<void> {
    if (!this.includes(path)) throw new StoreError("conflict", "This change reaches outside the selected folder. Check the whole personal space.");
    // locate follows links in the parent folders. A link at the file itself also redirects a save.
    if (await store.locate(path) !== join(store.root, path) || (!(await store.isGone(path)) && await store.isLink(path))) {
      throw new StoreError("invalid", `"${path}" uses a symbolic link. Sync the original file instead.`);
    }
  }
}
