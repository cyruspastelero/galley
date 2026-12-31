import type { Arrangement } from "../../src/core/arrange";
import type { DocSummary } from "../../src/core/types";

interface FolderNode {
  page?: DocSummary;
  folders: Map<string, FolderNode>;
  files: DocSummary[];
}
export interface TreeItem {
  /** The doc's path, or the folder's when no doc stands for it. */
  path: string;
  /** Where the docs under it are, ending in a slash. */
  folder: string;
  title: string;
  page?: DocSummary;
  children: TreeItem[];
}
interface Options {
  /** The folder to show, ending in a slash. Empty for the whole library. */
  prefix: string;
  /** Confluence's order: doc paths, and folders without docs ending in a slash. Without it folders come first. */
  order?: string[];
  /** The order a person gave the items of each folder. New ones come last. */
  arranged?: Arrangement;
  /** Folder path to the title to show. */
  folders?: Record<string, string>;
}

const newNode = (): FolderNode => ({ folders: new Map(), files: [] });

function descend(root: FolderNode, parts: string[]) {
  let node = root;
  for (const part of parts) {
    const child = node.folders.get(part) ?? newNode();
    node.folders.set(part, child);
    node = child;
  }
  return node;
}

function attachPages(node: FolderNode, prefix: string) {
  for (const [name, child] of node.folders) {
    const path = prefix + name;
    const sibling = node.files.find((file) => file.path === path + ".md");
    const index = child.files.find((file) => file.path === path + "/index.md");
    child.page = sibling ?? index;
    if (sibling) node.files = node.files.filter((file) => file !== sibling);
    else if (index) child.files = child.files.filter((file) => file !== index);
    attachPages(child, path + "/");
  }
}

export function tree(docs: DocSummary[], { prefix, order, arranged = {}, folders = {} }: Options): TreeItem[] {
  const root = newNode();
  const parts = (path: string) => path.slice(prefix.length).split("/");
  for (const doc of docs) descend(root, parts(doc.path).slice(0, -1)).files.push(doc);
  for (const path of Object.keys(folders)) if (path.startsWith(prefix)) descend(root, parts(path));
  attachPages(root, prefix);

  const ranks = new Map(order?.map((path, index) => [path, index]));
  const rank = (item: TreeItem): number =>
    item.page || !item.children.length
      ? (ranks.get(item.page ? item.path : item.folder) ?? Number.MAX_SAFE_INTEGER)
      : Math.min(...item.children.map(rank));

  function items(node: FolderNode, at: string): TreeItem[] {
    const inside = [...node.folders].map(([name, child]) => {
      const folder = at + name;
      const title = child.page?.title ?? folders[folder] ?? name;
      return { path: child.page?.path ?? folder, folder: folder + "/", title, page: child.page, children: items(child, folder + "/") };
    });
    const files = node.files.map((doc) => ({ path: doc.path, folder: "", title: doc.title, page: doc, children: [] }));
    if (!order) {
      const places = new Map((Object.hasOwn(arranged, at) ? arranged[at]! : []).map((item, index) => [item, index]));
      // A folder that got a page later is still listed as a folder.
      const place = (item: TreeItem) => places.get(item.page ? item.path : item.folder) ?? places.get(item.folder) ?? places.size;
      return [...inside, ...files].sort((a, b) => place(a) - place(b));
    }
    const isEmpty = (item: TreeItem) => Number(!item.page && !item.children.length);
    return [...inside, ...files].sort((a, b) => rank(a) - rank(b) || isEmpty(a) - isEmpty(b));
  }
  return items(root, prefix);
}
