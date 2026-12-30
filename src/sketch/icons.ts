import { ICONS } from "./assets.generated.js";
import { ICON_SIZE } from "./icon-file.js";

export interface Icon {
  /** Trusted markup in a 64 by 64 square: ours, or a reader's after `inkIcon`. */
  body: string;
  /** When to use it, in a few words. */
  use: string;
  /** The heading it is listed under. */
  group: string;
  /** Other words people look for it by. */
  also: string[];
}
export type IconSet = Record<string, Icon>;

export const builtInIcons: IconSet = ICONS;
export const isBuiltIn = (name: string): boolean => Object.hasOwn(ICONS, name);

export function drawIcon(icon: Icon, size: number): string {
  return `<g transform="scale(${Number((size / ICON_SIZE).toFixed(4))})">${icon.body}</g>`;
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length]!;
}

/** The names that come nearest to a word, by meaning first and by spelling second. */
export function closestNames(word: string, names: Record<string, readonly string[]>, amount = 3): string[] {
  const wanted = word.toLowerCase();
  const parts = wanted.split("-");
  const score = (candidate: string): number => {
    if (candidate === wanted) return 0;
    if (parts.includes(candidate) || candidate.split(/[\s-]/).includes(wanted)) return 1;
    const away = distance(candidate, wanted);
    return away <= Math.max(1, Math.floor(wanted.length / 3)) ? 1 + away : Number.POSITIVE_INFINITY;
  };
  return Object.entries(names)
    .map(([name, also]) => ({ name, score: Math.min(...[name, ...also].map((candidate) => score(candidate.toLowerCase()))) }))
    .filter(({ score: value }) => Number.isFinite(value))
    .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name))
    .slice(0, amount)
    .map(({ name }) => name);
}
