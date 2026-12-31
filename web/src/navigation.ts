import type { Arrangement } from "../../src/core/arrange";
import type { DocSummary } from "../../src/core/types";
import { docsIn, viewNames, type Mirror, type View } from "./mirror";
import { tree, type TreeItem } from "./tree";

type Item = TreeItem & { source?: View };

/** A path copied from Galley can include the local library root. Only search indexed targets. */
export function navigationQuery(text: string, root?: string) {
  const query = text.trim().toLowerCase().replaceAll("\\", "/");
  if (!root) return query;
  const prefix = root.toLowerCase().replaceAll("\\", "/").replace(/\/?$/, "/");
  if (!query.startsWith(prefix)) return query;
  const local = query.slice(prefix.length);
  return local && !local.endsWith("/") && !local.endsWith(".md") ? local + "/" : local;
}

/** Both views use the same page titles, folder names and order as the sidebar. */
export function libraries(docs: DocSummary[], mirror: Mirror | null, view: View, arranged?: Arrangement): Item[] {
  const sources: View[] = view === "mine" ? ["mine", "confluence"] : ["confluence", "mine"];
  return sources.flatMap((source) => {
    if (source === "confluence" && (!mirror || mirror.errorCode === "missing")) return [];
    const copy = source === "confluence" ? mirror : null;
    const children = tree(docsIn(source, docs, mirror), copy ? { ...copy, prefix: copy.folder + "/" } : { prefix: "", arranged });
    if (!children.length) return [];
    return [{ source, path: source, title: viewNames[source], folder: "", children }];
  });
}

export interface Destination {
  item: Item;
  rank: number;
  parent?: string;
  location?: { path: string; title: string };
  expanded?: boolean;
  detail?: string;
  children: Destination[];
}

function score(item: Item, query: string) {
  const title = item.title.toLowerCase();
  if (item.source) return Number(title === query);
  const path = item.path.toLowerCase();
  if (title === query || path === query || item.folder.toLowerCase() === query) return 4;
  if (title.startsWith(query)) return 3;
  if (title.includes(query)) return 2;
  return path.includes(query) || item.folder.toLowerCase().includes(query) ? 1 : 0;
}

function duplicates(items: Item[]) {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const item of items) {
    if (seen.has(item.title)) repeated.add(item.title);
    seen.add(item.title);
  }
  return repeated;
}

/** Keep ancestors for context, but rank the match itself ahead of those ancestors. */
export function destinations(roots: Item[], path: string, query: string, toggled: Set<string>) {
  function visit(items: Item[], parents: Item[], inside = false): Destination[] {
    const parent = parents.at(-1);
    const location = parent?.folder ? { path: parent.folder, title: parents.map((item) => item.title).join(" / ") } : undefined;
    const repeated = duplicates(items);
    return items.flatMap((entry) => {
      // The sidebar uses a bare directory name as a key. A folder route always ends in a slash.
      const item = entry.folder && !entry.page ? { ...entry, path: entry.folder } : entry;
      const match = query ? score(item, query) : 0;
      const current = !!path && (item.path === path || item.folder === path);
      const reveal = query || item.source || current || (item.folder && path.startsWith(item.folder));
      const open = (!!reveal || (parent?.source === "confluence" && items.length === 1)) !== toggled.has(item.path);
      const children = item.children.length && (open || query) ? visit(item.children, [...parents, item], inside || !!match) : [];
      if (query && !inside && !match && !children.length) return [];
      const row: Destination = { item, parent: parent?.path, location, children: open ? children : [], rank: query ? match : Number(current) };
      if (query ? children.length : item.children.length) row.expanded = open;
      if (match && !inside && !item.title.toLowerCase().includes(query)) {
        row.detail = item.folder.toLowerCase().includes(query) ? item.folder : item.path;
      } else if (repeated.has(item.title)) row.detail = item.path.replace(/\/$/, "").split("/").pop();
      return [row];
    });
  }

  const branches = visit(roots, []);
  const rows: Destination[] = [];
  let preferred: Destination | undefined;
  function list(children: Destination[]) {
    for (const row of children) {
      rows.push(row);
      if (row.rank > (preferred?.rank ?? 0)) preferred = row;
      list(row.children);
    }
  }
  list(branches);
  return { branches, rows, preferred: preferred ?? rows.find((row) => !row.item.source) };
}
