export interface Draft {
  text: string;
  base: string;
}

export function reconcile(draft: Draft, saved: string, hash: string): Draft | null {
  return draft.text === saved ? null : { text: draft.text, base: hash };
}

/** Pair occurrences, then keep the longest run of old positions still in order. No table of every pair of blocks. */
export function aligned(previous: string[], current: string[]): [number, number][] {
  const positions = new Map<string, number[]>();
  for (let index = previous.length - 1; index >= 0; index--) {
    const key = previous[index]!;
    const list = positions.get(key) ?? [];
    list.push(index);
    positions.set(key, list);
  }
  interface Match { old: number; now: number; previous?: Match }
  // For each length, the sequence ending earliest in the old document is easiest to extend.
  const ends: Match[] = [];
  current.forEach((key, now) => {
    const old = positions.get(key)?.pop();
    if (old === undefined) return;
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (ends[middle]!.old < old) low = middle + 1;
      else high = middle;
    }
    ends[low] = { old, now, previous: ends[low - 1] };
  });
  const kept: [number, number][] = [];
  for (let match = ends.at(-1); match; match = match.previous) kept.push([match.old, match.now]);
  return kept.reverse();
}

export function changes(previous: string[] | undefined, current: string[]) {
  if (!previous) return [];
  const kept = new Set(aligned(previous, current).map(([, now]) => now));
  return current.flatMap((_, index) => kept.has(index) ? [] : [index]);
}

export function route(hash: string) {
  if (!hash.startsWith("#/")) return "";
  try {
    return decodeURIComponent(hash.slice(2));
  } catch {
    return "";
  }
}

export { link, localLink } from "../../src/core/local-link";

export function filePath(folder: string, name: string) {
  const file = name.trim();
  const parts = folder.trim() ? folder.trim().split("/") : [];
  parts.push(file);
  if (parts.some((part) => !part || /^\.{1,2}$|[/\\\x00-\x1f]/.test(part))) return null;
  return parts.join("/") + (/\.md$/i.test(file) ? "" : ".md");
}

export function folderOf(path: string) {
  return path.split("/").slice(0, -1).join("/");
}

export function message(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}
