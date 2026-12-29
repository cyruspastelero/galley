import type { Block, Doc, DocVersion } from "../../src/core/types";
import { array, blockCheck, documentCheck, number, request, requestDoc, shape, string } from "./api";
import { unlockFiles } from "./access";
import { aligned } from "./model";

export interface Shown {
  doc: Doc;
  /** The version before it. Null for the oldest one. */
  before: Block[] | null;
}

const versionCheck = shape<Omit<DocVersion, "by">>({ id: string, time: string, what: string, size: number });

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
  const matches = aligned(before.map(({ key }) => key), now.map(({ key }) => key));
  matches.push([before.length, now.length]); // Include changes after the last match.
  const rows: Row[] = [];
  let old = 0;
  let current = 0;
  for (const [left, right] of matches) {
    while (old < left) rows.push({ block: before[old++]!, kind: "removed" });
    while (current < right) rows.push({ block: now[current++]!, kind: "new" });
    if (current < now.length) rows.push({ block: now[current++]!, kind: "same" });
    old++;
  }
  return rows;
}
