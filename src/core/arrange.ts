/**
 * The order a person gave the items in a folder. Folders are "" or end in "/". An item is the path of a doc, or of a
 * folder without one, which ends in "/". What is not listed comes last.
 */
export type Arrangement = Record<string, string[]>;

const INDEX = /\/index\.md$/i;

/** The folder that holds what is under this item. */
export function folderUnder(item: string): string {
  if (item.endsWith("/")) return item;
  return `${item.replace(INDEX.test(item) ? INDEX : /\.md$/i, "")}/`;
}

/** The folder that shows this item. An index page stands for its folder, so it shows one level up. */
export function folderAround(item: string): string {
  const name = folderUnder(item).slice(0, -1);
  return name.slice(0, name.lastIndexOf("/") + 1);
}

/** Where a path is after an item, with everything under it, went to another place. */
export function pathAfter(path: string, from: string, to: string): string {
  if (path === from) return to;
  const folder = folderUnder(from);
  return path.startsWith(folder) ? folderUnder(to) + path.slice(folder.length) : path;
}

/** Items that went to another folder leave the order of the old one. */
export function arrangementAfter(arranged: Arrangement, from: string, to: string): Arrangement {
  return Object.fromEntries(
    Object.entries(arranged).map(([folder, items]) => {
      const now = pathAfter(folder, folderUnder(from), folderUnder(to));
      return [now, items.map((item) => pathAfter(item, from, to)).filter((item) => folderAround(item) === now)];
    }),
  );
}
