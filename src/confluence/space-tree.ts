import type { SyncProgress } from "../core/progress.js";
import type { ConfluenceClient, PlacedPage } from "./client.js";

/** A page, or something else in the page tree that has pages under it. Those become plain folders here. */
export interface SpaceNode {
  id: string;
  kind: "page" | "folder";
  title: string;
  /** Empty at the top of the space. */
  parentId: string;
  /** 0 for a folder. */
  version: number;
  /**
   * What a folder is called on this computer. It stays the same when the folder gets another title. A page has it until
   * its doc is here.
   */
  name?: string;
  /** The version that was read again only to remember its blocks. Once is enough, also when that did not work. */
  reread?: number;
  /** When the page last changed in Confluence, if it says so. */
  changedAt?: string;
}
type Placed = SpaceNode & Pick<PlacedPage, "position">;

/**
 * Every page and folder of a space and what it is under, in Confluence's order, parents first. `known` are the nodes from
 * last time. When any request fails there is no answer at all, so half a list can never look like deleted pages.
 */
export async function readSpace(
  client: ConfluenceClient,
  spaceId: string,
  homeId: string | null,
  known: ReadonlyMap<string, SpaceNode>,
  onProgress?: (value: SyncProgress) => void,
): Promise<SpaceNode[]> {
  const count = (phase: "listing" | "checking") => (completed: number) => onProgress?.({ phase, completed, total: 0, path: "" });
  const pages = await client.spacePages(spaceId, count("listing"));
  const nodes = new Map(pages.map((page): [string, Placed] => [page.id, { ...toNode(page, "page", page.version), ...(page.changedAt ? { changedAt: page.changedAt } : {}) }]));
  // Folders are not in the list of pages. Those without any page can only be found from the home page down.
  const checking = count("checking");
  checking(0);
  const contents = homeId === null ? [] : await client.descendants(homeId, checking);
  const others = new Map(contents.filter(({ type }) => type !== "page").map((item) => [item.id, item]));
  for (const item of others.values()) if (item.type === "folder") nodes.set(item.id, toNode(item, "folder", 0));
  const parents = new Map(pages.flatMap(({ parentId, parentType }) => (parentId && parentType !== "page" ? [[parentId, parentType] as const] : [])));
  for (const { parentId, parentType } of others.values()) if (parentType !== "page" && parentId) parents.set(parentId, parentType);
  for (const [id, type] of parents) {
    if (nodes.has(id)) continue;
    const found = others.get(id) ?? (await client.container(type, id));
    const before = known.get(id);
    if (found) {
      nodes.set(id, toNode(found, "folder", 0));
      if (found.parentId && found.parentType !== "page") parents.set(found.parentId, found.parentType); // Visited by this same loop.
    } else if (before) nodes.set(id, { ...before, position: null });
  }
  return inTreeOrder([...nodes.values()], homeId);
}

function toNode({ id, title, parentId, position }: PlacedPage, kind: SpaceNode["kind"], version: number): Placed {
  return { id, kind, title, parentId, version, position };
}

function inTreeOrder(nodes: Placed[], homeId: string | null): SpaceNode[] {
  const ids = new Set(nodes.map(({ id }) => id));
  const children = new Map<string, Placed[]>();
  for (const node of nodes) {
    const parentId = ids.has(node.parentId) ? node.parentId : "";
    children.set(parentId, [...(children.get(parentId) ?? []), node]);
  }
  const seen = new Set<string>();
  const ordered: SpaceNode[] = [];
  const visit = ({ position: _, ...node }: Placed): void => {
    if (seen.has(node.id)) return;
    seen.add(node.id);
    ordered.push(node);
    for (const child of (children.get(node.id) ?? []).sort(bySibling)) visit(child);
  };
  const isHome = ({ id }: SpaceNode): number => Number(id === homeId);
  for (const top of (children.get("") ?? []).sort((a, b) => isHome(b) - isHome(a) || bySibling(a, b))) visit(top);
  for (const node of nodes) visit(node); // Left over only when pages moved while they were being listed.
  return ordered;
}

function bySibling(a: Placed, b: Placed): number {
  const [first, second] = [a.position ?? Infinity, b.position ?? Infinity];
  return first === second ? a.title.localeCompare(b.title) : first - second;
}
