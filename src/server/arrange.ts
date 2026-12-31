import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { type Arrangement, arrangementAfter, folderAround, folderUnder, pathAfter } from "../core/arrange.js";
import type { PageLinks } from "../confluence/links.js";
import { moveTreeByHand } from "../confluence/mirror-files.js";
import { oneMoveAtATime } from "../confluence/moves-lock.js";
import { writeWhole } from "./history-files.js";
import { type DocStore, foldCase, StoreError } from "./store.js";
import { warn } from "./warnings.js";

const isArrangement = (value: unknown): value is Arrangement =>
  typeof value === "object" && value !== null && !Array.isArray(value) &&
  Object.values(value).every((items) => Array.isArray(items) && items.every((item) => typeof item === "string"));

/** Kept in the settings folder, so arranging never changes a file in the docs folder that somebody else shares. */
export class ArrangedDocs {
  constructor(private readonly store: DocStore, private readonly file: string) {}

  /** Only the order is lost with a damaged file, so the library still opens. */
  async read(): Promise<Arrangement> {
    try {
      const value: unknown = JSON.parse(await readFile(this.file, "utf8"));
      if (isArrangement(value)) return value;
      throw new Error("The saved order of the docs is damaged.");
    } catch (error: unknown) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) warn("order", error);
      return {};
    }
  }

  private async write(arranged: Arrangement): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    await writeWhole(this.file, JSON.stringify(arranged));
  }

  /** Runs a move, and keeps the order of what moved. */
  follow<T extends { path: string }>(from: string, move: () => Promise<T>): Promise<T> {
    return oneMoveAtATime(async () => {
      const moved = await move();
      const arranged = await this.read();
      if (Object.keys(arranged).length) await this.write(arrangementAfter(arranged, from, moved.path));
      return moved;
    });
  }

  /** Puts an item in a folder, at the place it has in `order`: the items of that folder, with this one still under its old path. */
  place(links: PageLinks, item: string, into: string, order: string[]): Promise<string> {
    return oneMoveAtATime(async () => {
      if (into !== "" && !into.endsWith("/")) throw new StoreError("invalid", "Choose a folder in this library.");
      if (!order.includes(item)) throw new StoreError("invalid", "The order must include the item you moved.");
      const paths = (await this.store.list()).map(({ path }) => path);
      const under = folderUnder(item);
      if (!paths.some((path) => path === item || (item.endsWith("/") && path.startsWith(item)))) {
        throw new StoreError("missing", `"${item}" is not here any more.`);
      }
      if (into.startsWith(under)) throw new StoreError("invalid", "A page or folder cannot go inside itself.");
      const around = folderAround(item);
      const target = into + item.slice(around.length);
      if (target !== item) {
        if (into !== "" && item.toLowerCase() === "index.md") {
          throw new StoreError("invalid", `"${item}" would become the page of that folder. Rename it first.`);
        }
        const moves = new Map(paths.filter((path) => path === item || path.startsWith(under)).map((path) => [path, pathAfter(path, item, target)]));
        this.refuseMerge(paths.filter((path) => !moves.has(path)), folderUnder(target));
        await moveTreeByHand(this.store, links, moves);
      }
      const arranged = arrangementAfter(await this.read(), item, target);
      await this.write({ ...arranged, [into]: [...new Set(order.map((name) => (name === item ? target : name)))] });
      return target;
    });
  }

  /** Two folders with one name would become one, and a page could end up over pages that are not its own. */
  private refuseMerge(staying: string[], folder: string): void {
    const [inside, page] = [foldCase(folder), foldCase(`${folder.slice(0, -1)}.md`)];
    if (staying.map(foldCase).some((path) => path === page || path.startsWith(inside))) {
      throw new StoreError("exists", `"${folder.slice(0, -1)}" already exists there. Rename one of them first.`);
    }
  }
}
