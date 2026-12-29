/** Small changes to a text, by position. Everything outside them stays byte for byte. */
export interface Splice {
  from: number;
  to: number;
  text: string;
}
export interface Range {
  start: number;
  end: number;
}

export function splice(text: string, changes: Splice[]) {
  let at = 0;
  let result = "";
  for (const change of [...changes].sort((a, b) => a.from - b.from || a.to - b.to)) {
    result += text.slice(at, Math.max(at, change.from)) + change.text;
    at = Math.max(at, change.to);
  }
  return result + text.slice(at);
}

export const newlineOf = (text: string) => /\r\n|\n|\r/.exec(text)?.[0] ?? "\n";
const lineStart = (text: string, at: number) => Math.max(text.lastIndexOf("\n", at - 1), text.lastIndexOf("\r", at - 1)) + 1;
function lineEnd(text: string, at: number) {
  const found = text.slice(at).search(/[\r\n]/);
  return found < 0 ? text.length : at + found;
}
export const indentAt = (text: string, at: number) => /^[ \t]*/.exec(text.slice(lineStart(text, at)))![0];

/** Whether nothing else is written on the lines this statement takes. */
function isAlone(text: string, { start, end }: Range) {
  return !text.slice(lineStart(text, start), start).trim() && /^[ \t]*;?[ \t]*$/.test(text.slice(end, lineEnd(text, end)));
}

/** Puts statements in the place of one. */
export function replaceStatement(text: string, range: Range, statements: string[]): Splice {
  if (!statements.length) return removeStatement(text, range);
  const between = isAlone(text, range) ? newlineOf(text) + indentAt(text, range.start) : "; ";
  return { from: range.start, to: range.end, text: statements.join(between) };
}

function removeStatement(text: string, range: Range): Splice {
  if (isAlone(text, range)) {
    const from = lineStart(text, range.start);
    const to = lineEnd(text, range.end);
    const after = /^(?:\r\n|\n|\r)/.exec(text.slice(to))?.[0].length ?? 0;
    if (after) return { from, to: to + after, text: "" };
    return { from: from - (/(?:\r\n|\n|\r)$/.exec(text.slice(0, from))?.[0].length ?? 0), to, text: "" };
  }
  const after = /^[ \t]*;[ \t]*/.exec(text.slice(range.end))?.[0].length;
  if (after) return { from: range.start, to: range.end + after, text: "" };
  const before = /;[ \t]*$/.exec(text.slice(0, range.start))?.[0].length ?? 0;
  return { from: range.start - before, to: range.end, text: "" };
}

export function lineAfter(text: string, at: number, line: string, indent = indentAt(text, at)): Splice {
  const end = lineEnd(text, at);
  return { from: end, to: end, text: newlineOf(text) + indent + line };
}
