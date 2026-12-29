import type { AdfNode } from "./adf.js";
import type { Loss, Original } from "./originals.js";

/** Something in the doc that did not come from the page as it is: a changed or new block, the title, or hidden text. */
export interface Addition {
  source: string;
  /** Text that was in the doc before, such as an old title. */
  before?: string;
  /** Hidden text can swallow a part, but need not have replaced one. */
  isHidden?: true;
}

/** Above this, working out what replaced what takes too long. Then every missing part is a loss. */
const MOST_PAIRS = 40_000;
const PLACEHOLDER = /\{\s*kept\b/i;
/** Languages written without spaces are compared letter by letter. */
const WORD = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]|[\p{L}\p{N}]+/gu;
/** Names of parts that show as a placeholder. The others, such as "text colours", say nothing about the text. */
const NAMED_PART = / macro$|^an? /;

const wordsIn = (text: string): Set<string> => new Set(text.toLowerCase().match(WORD) ?? []);

/** Every word a block can show in Markdown, with the addresses of its links. */
function readable({ text, attrs = {}, marks = [], content = [] }: AdfNode): string {
  const shown = ["text", "title", "alt", "url", "shortName"].map((name) => attrs[name]).filter((value) => typeof value === "string");
  return [text ?? "", ...shown, ...marks.map(({ attrs: link }) => String(link?.["href"] ?? "")), ...content.map(readable)].join(" ");
}

function shared(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let count = 0;
  for (const word of a) if (b.has(word)) count += 1;
  return count;
}

/**
 * The parts of a page that would be lost although the reader did not plainly delete them. A missing part counts as deleted
 * only when everything new in the doc is clearly something else: each new block is an edit of another missing block, and has
 * nothing of this one in it, and none sits where this one was. When in doubt it is a loss, because asking once too often costs less than losing it.
 */
export function findLosses(originals: readonly Original[], kept: ReadonlySet<number>, { changed, unclear }: { changed: ReadonlySet<number>; unclear: ReadonlySet<number> }, additions: readonly Addition[]): Loss[] {
  const missing = originals.flatMap((original, index) => (kept.has(index) ? [] : [{ original, index, words: wordsIn(original.nodes.map(readable).join(" ")) }]));
  const lossy = missing.filter(({ original }) => original.lost.length);
  if (lossy.length === 0) return [];
  const fresh = additions.map(({ source, before, isHidden }) => ({ words: wordsIn(source), hasPlaceholder: PLACEHOLDER.test(source), before: wordsIn(before ?? ""), isHidden }));
  const isTooMuch = fresh.length * missing.length > MOST_PAIRS;
  const overlaps = isTooMuch ? [] : fresh.map(({ words }) => missing.map((other) => shared(words, other.words)));

  const isReplaced = (part: (typeof missing)[number]): boolean => {
    if (isTooMuch) return true;
    const own = new Set([...part.words, ...part.original.lost.filter((name) => NAMED_PART.test(name)).flatMap((name) => [...wordsIn(name.replace(/^an? /, ""))])]);
    const place = missing.indexOf(part);
    const used = new Set([place]);
    return fresh.some(({ words, hasPlaceholder, before, isHidden }, row) => {
      if (hasPlaceholder) return true;
      const ofPart = shared(words, own);
      if (isHidden) return ofPart > 0;
      // The best explanation for this block: the title it was, or another missing block it is an edit of.
      let source = -1;
      let most = shared(words, before);
      missing.forEach((_, other) => {
        const count = overlaps[row]?.[other] ?? 0;
        if (!used.has(other) && count > most) [source, most] = [other, count];
      });
      used.add(source);
      if (most * 2 < words.size || most <= ofPart) return true;
      const explained = source === -1 ? before : missing[source]?.words;
      return [...words].some((word) => own.has(word) && !explained?.has(word));
    });
  };
  return lossy.flatMap((part): Loss[] => {
    const { original, index } = part;
    // Nobody can plainly delete what they never saw.
    if (original.prints.length === 0) return [{ ...original, reason: "hidden" }];
    if (unclear.has(index)) return [{ ...original, reason: "unclear" }];
    return changed.has(index) || isReplaced(part) ? [{ ...original, reason: "changed" }] : [];
  });
}
