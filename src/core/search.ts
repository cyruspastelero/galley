import type { DocSummary, SearchResult } from "./types.js";

const MAX_MATCHES_PER_DOC = 5;
export const MAX_SEARCH_RESULTS = 50;
const MAX_EXCERPT = 200;

/** Lowercasing İ adds a combining dot, shifting every later match in the line. */
function originalOffset(text: string, lower: string, index: number): number {
  if (lower.length === text.length) return index;
  let offset = 0;
  for (const character of text) {
    index -= character.toLowerCase().length;
    if (index < 0) break;
    offset += character.length;
  }
  return offset;
}

/** Map a literal, lowercased match back to the characters we will show. */
export function matchRange(text: string, needle: string) {
  const lower = text.toLowerCase();
  const index = lower.indexOf(needle);
  if (index < 0 || !needle) return null;
  if (text.length === lower.length) return { start: index, end: index + needle.length };
  const start = originalOffset(text, lower, index);
  const last = originalOffset(text, lower, index + needle.length - 1);
  return { start, end: last + (text.codePointAt(last)! > 0xffff ? 2 : 1) };
}

/** Find the match before clipping. Keep room for ellipses unless the match needs it. */
export function searchExcerpt(text: string, needle: string, limit = MAX_EXCERPT): string | null {
  const match = matchRange(text, needle);
  if (!match) return null;
  if (text.length <= limit) return text;
  const length = match.end - match.start;
  const width = Math.min(limit, Math.max(limit - 2, length));
  const context = Math.max(0, Math.floor((width - length) / 2));
  let start = Math.max(0, Math.min(match.start - context, text.length - width));
  let end = start + width;
  // Do not split a surrogate pair at either edge.
  if (/[\uDC00-\uDFFF]/.test(text[start]!)) start++;
  if (/[\uDC00-\uDFFF]/.test(text[end] ?? "")) end--;
  const visible = text.slice(start, end);
  if (width > limit - 2) return visible;
  return (start ? "…" : "") + visible + (end < text.length ? "…" : "");
}

/** The caller trims and lowercases the query once for the whole library. */
export function matchDoc({ path, title }: Pick<DocSummary, "path" | "title">, markdown: string, needle: string): SearchResult | null {
  const matches: SearchResult["matches"] = [];
  for (const [index, raw] of markdown.split("\n").entries()) {
    const text = searchExcerpt(raw.trim(), needle);
    if (text !== null) matches.push({ line: index + 1, text });
    if (matches.length === MAX_MATCHES_PER_DOC) break;
  }
  return matches.length || title.toLowerCase().includes(needle) || path.toLowerCase().includes(needle) ? { path, title, matches } : null;
}

/** Ties stay in library order. A path on its own is the weakest match. */
export function rankResults(results: (SearchResult | null)[], needle: string): SearchResult[] {
  const rank = ({ title, matches }: SearchResult): number => {
    const lower = title.toLowerCase();
    if (lower === needle) return 0;
    if (lower.startsWith(needle)) return 1;
    if (lower.includes(needle)) return 2;
    return matches.length ? 3 : 4;
  };
  return results.filter((item) => item !== null).sort((a, b) => rank(a) - rank(b)).slice(0, MAX_SEARCH_RESULTS);
}
