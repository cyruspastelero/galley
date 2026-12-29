/** Words that say nothing by themselves. Dropping any other one, such as "not", "5", "kg" or "failed", can change the meaning. */
const FILLERS = new Set(["a", "an", "the", "this", "that", "these", "those", "is", "are", "please"]);
const WORD = /^\p{L}/u;

/** Every word, number and symbol, written the same way in every font and at the start of a sentence. */
export function tokensOf(text: string): string[] {
  const plain = text.normalize("NFC").replace(/[\u200b-\u200d\u2060\ufeff\u00ad]/g, "").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[‐-―−]/g, "-");
  const tokens = plain.match(/[\p{L}\p{M}\p{N}]+|[^\s\p{L}\p{M}\p{N}]/gu) ?? [];
  return tokens.map((token, index) => {
    // In a short word or after a number, capitals count: "5 MB" is not "5 mB", and "US" is not "us".
    const isPlain = /^\p{L}{4,}$/u.test(token) && !/\p{N}$/u.test(tokens[index - 1] ?? "");
    return isPlain || (index === 0 && /^\p{Lu}\p{Ll}+$/u.test(token)) ? token.toLowerCase() : token;
  });
}

export const sameWords = (first: string, second: string): boolean => keyOf(first) === keyOf(second);
export const keyOf = (text: string): string => tokensOf(text).join(" ");

/** True when `after` is `before` without some words that say nothing. Everything else is for a person to judge. */
export function isShortened(before: string, after: string): boolean {
  const [all, left] = [tokensOf(before), tokensOf(after)];
  if (!left.length || left.length >= all.length) return false;
  let next = 0;
  for (const [index, token] of all.entries()) {
    if (token === left[next]) next += 1;
    else if (!FILLERS.has(token) || !WORD.test(all[index + 1] ?? "")) return false;
  }
  return next === left.length;
}

/** How many words two texts share, from 0 to 1. Only for guessing which box became which, never for saying they are the same. */
export function likeness(first: string, second: string): number {
  const [a, b] = [first, second].map((text) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])) as [Set<string>, Set<string>];
  if (!a.size || !b.size) return 0;
  return [...a].filter((word) => b.has(word)).length / Math.min(a.size, b.size);
}
