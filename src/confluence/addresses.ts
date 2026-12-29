import { createHash } from "node:crypto";
import { join } from "node:path";
import { type DocStore, StoreError } from "../server/store.js";

export interface Addresses {
  /** Names what a file is, not where it is: the page it became, or the content of a picture. So moving docs changes nothing. */
  address(path: string): string;
  /** What `address` answered for pages and pictures, by full path. */
  targets(): Record<string, string>;
}

/** `before` helps with files that are gone: a link to one still leads where it did. */
export function addressesIn(root: string, pageOf: (path: string) => string | null, pictures: ReadonlyMap<string, string>, before: Record<string, string> = {}): Addresses {
  const targets = new Map<string, string>();
  return {
    address(path) {
      const file = join(root, path);
      const page = pageOf(path);
      const picture = pictures.get(path);
      const found = page !== null ? `page:${page}` : picture !== undefined ? `picture:${picture}` : Object.hasOwn(before, file) ? before[file] : undefined;
      if (found !== undefined) targets.set(file, found);
      return found ?? `file:${file}`;
    },
    targets: () => Object.fromEntries(targets),
  };
}

/** A hash of each of these files. Those that cannot be read are left out. */
export async function hashFiles(store: DocStore, paths: Iterable<string>): Promise<Map<string, string>> {
  const hashes = new Map<string, string>();
  for (const path of new Set(paths)) {
    try {
      hashes.set(path, createHash("sha256").update(await store.readFile(path)).digest("hex"));
    } catch (error: unknown) {
      if (!(error instanceof StoreError)) throw error;
    }
  }
  return hashes;
}
