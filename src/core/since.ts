import { buildDoc } from "./document.js";

export interface Part {
  /** 1-based line where it starts in its own version. */
  line: number;
  text: string;
}
export interface Difference {
  added: Part[];
  removed: Part[];
}

/** The top-level blocks of a doc as they are written, and what is above them. */
export function partsOf(markdown: string): Part[] {
  const lines = markdown.split("\n");
  const starts = [...new Set([1, ...buildDoc("doc.md", markdown, "").blocks.map(({ line }) => line)])].sort((a, b) => a - b);
  return starts.map((line, index) => ({ line, text: lines.slice(line - 1, (starts[index + 1] ?? lines.length + 1) - 1).join("\n").trim() })).filter(({ text }) => text !== "");
}

/** The parts that `others` does not have, or has less often. */
export function missingFrom(others: readonly Part[], parts: readonly Part[]): Part[] {
  const counts = new Map<string, number>();
  for (const { text } of others) counts.set(text, (counts.get(text) ?? 0) + 1);
  return parts.filter(({ text }) => {
    const count = counts.get(text) ?? 0;
    counts.set(text, count - 1);
    return count <= 0;
  });
}

/** What is new and what is gone. A part that only moved is neither. */
export function difference(before: readonly Part[], after: readonly Part[]): Difference {
  return { added: missingFrom(before, after), removed: missingFrom(after, before) };
}
