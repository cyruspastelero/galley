import { describe, expect, it } from "vitest";
import { align, type Remembered } from "../src/confluence/align.js";

/** Each word is a block. "a1" and "a2" look like "a" but are not the same. "." does not show. "a+b" became two blocks. */
const originals = (words: string): Remembered[] => words.split(" ").map((word) => ({ kind: word, prints: word === "." ? [] : word.split("+").map((part) => part.replace(/\d/, "")) }));
const show = (before: string, after: string): string => {
  const words = before.split(" ");
  const prints = after ? after.split(" ") : [];
  const { parts, changed, unclear } = align(originals(before), prints);
  const line = parts.map((part) => (part.type === "block" ? `(${prints[part.index]})` : `${words[part.index]}${part.isCopy ? "'" : ""}`)).join(" ");
  return [line, changed.length && `changed ${changed.map((index) => words[index]).join(" ")}`, unclear.length && `unclear ${unclear.map((index) => words[index]).join(" ")}`].filter(Boolean).join(" | ");
};

describe("matching blocks with their originals", () => {
  it.each([
    ["nothing changed", "a b1 b2 c", "a b b c", "a b1 b2 c"],
    ["one edited", "a b c", "a x c", "a (x) c | changed b"],
    ["one deleted", "a b c", "a c", "a c"],
    ["one added", "a b", "a x b", "a (x) b"],
    ["two swapped", "a b c", "b a c", "b a c"],
    ["lookalikes told apart by their neighbours", "a b1 c b2 d", "a c b d", "a c b2 d"],
    ["lookalikes nothing tells apart", "a b1 b2 c", "a b c", "a (b) c | unclear b1 b2"],
    ["lookalikes whose neighbour changed", "a b1 c b2 d", "a x b d", "a (x) (b) d | changed c | unclear b1 b2"],
    ["one of two equal ones edited", "a a c", "x a c", "(x) a c | changed a"],
    ["a copy", "a b", "a b a", "a b a'"],
    ["a block that became two", "a+b c", "a b x", "a+b (x) | changed c"],
    ["half of a block that became two", "a+b c", "a c", "(a) c | changed a+b"],
    ["something put inside a block that became two", "a+b c", "a x b c", "(a) (x) (b) c | changed a+b"],
    ["text of a macro that is also elsewhere", "b1 a+b c", "b a b x", "b1 a+b (x) | changed c"],
    ["empty lines", ". a . . b .", "b x a", "b . (x) . a . ."],
    ["everything deleted", "a b", "", ""],
  ])("%s", (_name, before, after, expected) => {
    expect(show(before, after)).toBe(expected);
  });

  it("does not hang on a huge page of blocks that all look the same", () => {
    const many = Array.from({ length: 20_000 }, (_, index): Remembered => ({ kind: String(index % 2), prints: ["a"] }));
    const started = performance.now();
    const { parts, unclear } = align(many, Array.from({ length: 19_999 }, () => "a"));
    expect(parts.every(({ type }) => type === "block")).toBe(true);
    expect(unclear).toHaveLength(20_000);
    expect(performance.now() - started).toBeLessThan(5000);
  });
});
