import type { Fate, Writer } from "../core/types.js";

/** What is kept, for each docs folder. The reasons are in docs/design.md. */
export const LIMITS = {
  /** Of each doc, whatever their age and size. */
  newest: 20,
  age: 90 * 24 * 60 * 60_000,
  /** Of all texts together, in characters. */
  size: 200_000_000,
  /** Whatever their size, because an agent may still be at work on them. */
  recent: 24 * 60 * 60_000,
} as const;

const BURST_MS = 60_000;
/** Another process may be about to write between two versions that are this new. */
const SETTLED_MS = 10_000;

export interface Entry {
  id: string;
  time: number;
  by: Writer | Fate;
  hash: string;
  size: number;
  /** Where the doc was, or went, when it moved. In the same history, like the path it is under. */
  other?: string;
  /** An agent was told about this version and may ask for it again, so it is not thinned. */
  held?: boolean;
}

/**
 * The versions of one doc, oldest first, that a burst of saves in the app can do without. Only what the reader typed over
 * their own text goes. Two agents look the same on disk, so nothing they wrote is ever thinned.
 */
export function thin(entries: readonly Entry[], now: number): Entry[] {
  const dropped: Entry[] = [];
  let kept = -Infinity;
  /** The longest text since the last one that is kept, in case most of it is deleted next. */
  let longest: Entry | null = null;
  entries.forEach((entry, index) => {
    if (longest && entry.size < longest.size / 2) {
      dropped.splice(dropped.indexOf(longest), 1);
      longest = null;
    }
    const next = entries[index + 1];
    const isTyped = entry.by === "edited" && !entry.held && (!next || next.by === "edited");
    const isSettled = !!next && now - next.time > SETTLED_MS;
    if (index === 0 || !isTyped || !isSettled || entry.time - kept >= BURST_MS) {
      kept = entry.time;
      if (!isTyped || (longest && entry.size >= longest.size)) longest = null;
      return;
    }
    dropped.push(entry);
    if (!longest || entry.size >= longest.size) longest = entry;
  });
  // The burst may go on, and then most of the text may still be deleted.
  return dropped.filter((entry) => entry !== longest);
}

/** The versions that are too old, or too much together. The newest of each doc always stay. */
export function drop(docs: readonly (readonly Entry[])[], now: number): Entry[] {
  const older = docs.flatMap((entries) => entries.slice(0, -LIMITS.newest)).sort((a, b) => a.time - b.time);
  const users = new Map<string, number>();
  let size = 0;
  for (const { hash, size: own } of docs.flat()) {
    if (!users.has(hash)) size += own;
    users.set(hash, (users.get(hash) ?? 0) + 1);
  }
  return older.filter((entry) => {
    const isRecent = now - entry.time <= LIMITS.recent;
    if (now - entry.time <= LIMITS.age && (isRecent || size <= LIMITS.size)) return false;
    const left = (users.get(entry.hash) ?? 1) - 1;
    users.set(entry.hash, left);
    if (left === 0) size -= entry.size;
    return true;
  });
}
