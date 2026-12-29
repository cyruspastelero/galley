import type { Block, Doc, DocVersion } from "../../src/core/types";
import { array, documentCheck, number, request, requestDoc, shape, string } from "./api";
import { unlockFiles } from "./access";
import { changes } from "./model";

export interface Shown {
  doc: Doc;
  /** The version before it. Null for the oldest one. */
  before: Block[] | null;
}

const versionCheck = shape<Omit<DocVersion, "by">>({ id: string, time: string, what: string, size: number });
const blockCheck = shape<Block>({ key: string, html: string, line: number });

export const historyApi = {
  list: (path: string) => request("history?path=" + encodeURIComponent(path), shape({ versions: array(versionCheck) })),
  version: async (path: string, id: string): Promise<Shown> => {
    const { doc, before } = await request(
      "history/version?" + new URLSearchParams({ path, id }),
      shape<Shown>({ doc: documentCheck, before: (v): v is Block[] | null => v === null || array(blockCheck)(v) }),
    );
    // The old blocks may show pictures too, which need the key in the same way.
    return { doc: unlockFiles(doc), before: before && unlockFiles({ ...doc, blocks: before }).blocks };
  },
  restore: (path: string, id: string, baseHash: string) => requestDoc("history/restore", { path, id, baseHash }),
};

export interface Row {
  block: Block;
  kind: "same" | "new" | "removed";
}

/** The blocks of a version, with those that it no longer has where they were. */
export function compare(before: Block[] | null, now: Block[]): Row[] {
  if (!before) return now.map((block) => ({ block, kind: "same" }));
  const [old, keys] = [before, now].map((blocks) => blocks.map(({ key }) => key)) as [string[], string[]];
  const added = new Set(changes(old, keys));
  const removed = new Set(changes(keys, old));
  /** Where each block that stayed is now, by its key. The same block can be there more than once. */
  const places = new Map<string, number[]>();
  keys.forEach((key, index) => {
    if (!added.has(index)) places.set(key, [...(places.get(key) ?? []), index]);
  });
  const after = new Map<number, Row[]>();
  let last = -1;
  before.forEach((block, index) => {
    if (removed.has(index)) after.set(last, [...(after.get(last) ?? []), { block, kind: "removed" }]);
    else last = places.get(block.key)!.shift()!;
  });
  return [...(after.get(-1) ?? []), ...now.flatMap((block, index): Row[] => [{ block, kind: added.has(index) ? "new" : "same" }, ...(after.get(index) ?? [])])];
}
