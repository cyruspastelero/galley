import type { FlowLine } from "./flowchart.js";
import { keyOf } from "./words.js";

/** One side of a comparison: what is in it, what holds what, and how it is joined. By id. */
export interface Side {
  words: ReadonlyMap<string, string>;
  groupOf: (id: string) => string | null;
  lines: readonly Pick<FlowLine, "from" | "to" | "words" | "line" | "heads">[];
}

const ROUNDS = 4;

/**
 * Tells boxes with the same words apart by their group and arrows, and then by those of their neighbours. The same number
 * on both sides means that they look alike from there. It only helps to pair them: what differs is still looked for after.
 */
export function placesIn(sides: readonly [Side, Side]): [Map<string, number>, Map<string, number>] {
  const known = new Map<string, number>();
  const numberOf = (text: string): number => {
    if (!known.has(text)) known.set(text, known.size);
    return known.get(text)!;
  };
  const joins = sides.map(({ lines }) => {
    const found = new Map<string, { sign: string; other: string }[]>();
    const add = (id: string, sign: string, other: string): void => void (found.get(id)?.push({ sign, other }) ?? found.set(id, [{ sign, other }]));
    for (const { from, to, words, line, heads } of lines) {
      const sign = JSON.stringify([keyOf(words), line, heads]);
      add(from, `${heads === "end" ? "out" : ""}${sign}`, to);
      add(to, `${heads === "end" ? "in" : ""}${sign}`, from);
    }
    return found;
  });
  let places = sides.map(({ words }) => new Map([...words].map(([id, text]) => [id, numberOf(keyOf(text))])));
  for (let round = 0; round < ROUNDS; round += 1) {
    places = sides.map(({ words, groupOf }, side) => {
      const before = places[side]!;
      const next = [...words.keys()].map((id): [string, number] => {
        const around = (joins[side]!.get(id) ?? []).map(({ sign, other }) => `${sign}${before.get(other) ?? "?"}`).sort();
        return [id, numberOf(JSON.stringify([before.get(id), before.get(groupOf(id) ?? "") ?? null, around]))];
      });
      return new Map(next);
    });
  }
  return places as [Map<string, number>, Map<string, number>];
}
