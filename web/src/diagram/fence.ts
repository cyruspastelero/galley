import { newlineOf } from "./text";

/** A ```mermaid block in a doc. */
export interface Fence {
  code: string;
  /** Where its lines sit in the doc, without the fence lines. */
  from: number;
  to: number;
  hasLines: boolean;
  /** What stands in front of its lines, in a list or a quote. */
  prefix: string;
  open: { at: number; marks: string };
  close: { at: number; marks: string } | null;
}

interface Line {
  text: string;
  end: string;
  at: number;
}

function linesOf(text: string): Line[] {
  const lines: Line[] = [];
  let at = 0;
  for (const match of text.matchAll(/([^\r\n]*)(\r\n|\n|\r|$)/g)) {
    if (match.index !== at || (at === text.length && lines.at(-1)?.end === "")) continue;
    lines.push({ text: match[1]!, end: match[2]!, at });
    at += match[0].length;
    if (!match[2]) break;
  }
  return lines;
}

const OPEN = /^((?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])))*[ \t]*)(`{3,}(?=[^`]*$)|~{3,})[ \t]*([^\s`{]*)/;
const quotes = (text: string) => text.split(">").length - 1;

/** Takes what the list or quote puts in front of a line off again. Null when the line is outside of it. */
function strip(line: string, prefix: string): string | null {
  let rest = line;
  for (const part of prefix.split(/(?<=>)/)) {
    if (part.endsWith(">")) {
      const mark = /^[ \t]*>/.exec(rest);
      if (!mark) return null;
      rest = rest.slice(mark[0].length);
      continue;
    }
    const width = part.length;
    rest = rest.slice(Math.min(width, /^[ \t]*/.exec(rest)![0].length));
  }
  return rest;
}

/** Every mermaid block, in order. Blocks shown inside another fence are only text, so they don't count. */
export function findFences(markdown: string): Fence[] {
  const lines = linesOf(markdown);
  const found: Fence[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const opening = OPEN.exec(line.text);
    if (!opening) continue;
    const [, lead = "", marks = "", language = ""] = opening;
    const prefix = lead.replace(/[^>\t]/g, " ");
    const closing = new RegExp(`^ {0,3}\\${marks[0]!}{${marks.length},}[ \\t]*$`);
    const inside: { line: Line; code: string }[] = [];
    let close: Fence["close"] = null;
    let next = index + 1;
    for (; next < lines.length; next += 1) {
      const code = strip(lines[next]!.text, prefix);
      if (code === null) break;
      if (closing.test(code)) {
        const own = code.trim();
        close = { at: lines[next]!.at + lines[next]!.text.lastIndexOf(own), marks: own };
        break;
      }
      inside.push({ line: lines[next]!, code });
    }
    index = close ? next : next - 1;
    if (language.toLowerCase() !== "mermaid") continue;
    const last = inside.at(-1)?.line;
    const from = line.at + line.text.length + line.end.length;
    found.push({
      code: inside.map(({ line: { end }, code }, at) => code + (at < inside.length - 1 ? end : "")).join(""),
      from,
      to: last ? last.at + last.text.length : from,
      hasLines: inside.length > 0,
      prefix,
      open: { at: line.at + lead.length, marks },
      close,
    });
  }
  return found;
}

/** The doc with other text in one block. Lines that stay the same are copied as they are. */
export function replaceFence(markdown: string, index: number, code: string): string {
  const fences = findFences(markdown);
  const fence = fences[index];
  if (fence?.code === code) return markdown;
  if (!fence) throw new Error("The diagram is no longer in the doc.");
  const newline = newlineOf(markdown);
  const old = linesOf(markdown.slice(fence.from, fence.to)).map(({ text }) => ({ raw: text, code: strip(text, fence.prefix) }));
  const isEmpty = !fence.hasLines;
  let at = 0;
  const lines = linesOf(code).map(({ text, end }) => {
    const same = isEmpty ? -1 : old.findIndex((line, position) => position >= at && line.code === text);
    if (same >= 0) at = same + 1;
    return { text: same >= 0 ? old[same]!.raw : (fence.prefix + text).trimEnd() && fence.prefix + text, end };
  });
  let body = lines.map(({ text, end }) => text + end).join("");
  const isAtEnd = fence.from === markdown.length && !/[\r\n]$/.test(markdown);
  if (isAtEnd) body = newline + body;
  else if (isEmpty && fence.to < markdown.length) body += newline;
  const longest = Math.max(0, ...[...code.matchAll(/^[ \t]*(`{3,}|~{3,})/gm)].map(([, marks]) => (marks![0] === fence.open.marks[0] ? marks!.length : 0)));
  const more = fence.open.marks[0]!.repeat(Math.max(0, longest + 1 - fence.open.marks.length));
  const openEnd = fence.open.at + fence.open.marks.length;
  const next =
    markdown.slice(0, openEnd) + more + markdown.slice(openEnd, fence.from) + body + (fence.close ? markdown.slice(fence.to, fence.close.at) + more + markdown.slice(fence.close.at) : markdown.slice(fence.to));
  const after = findFences(next).map((one) => one.code);
  const expected = fences.map((one, position) => (position === index ? code : one.code));
  if (JSON.stringify(after) !== JSON.stringify(expected)) throw new Error("The diagram can’t be written into this part of the doc. Copy its text and put it there by hand.");
  return next;
}

export interface Target {
  code: string;
  /** Its place among the doc's mermaid blocks. */
  at: number;
  /** All blocks of the doc when the editor opened. */
  codes: string[];
}
export type Place = { state: "here" | "changed"; index: number; code: string } | { state: "gone" | "unclear" };

/** `count` is its place among the diagrams with the same text. */
export function targetIn(markdown: string, code: string, count: number): Target {
  const codes = findFences(markdown).map((fence) => fence.code);
  const same = codes.flatMap((other, index) => (other === code ? [index] : []));
  return { code, at: same[count] ?? -1, codes };
}

/** Finds the block again in a doc that may have changed. */
export function locate(markdown: string, { code, at, codes }: Target): Place {
  const now = findFences(markdown).map((fence) => fence.code);
  if (at < 0) return { state: "unclear" };
  const before = codes.filter((other) => other === code).length;
  const same = now.flatMap((other, index) => (other === code ? [index] : []));
  if (now.length === codes.length && now[at] === code) return { state: "here", index: at, code };
  if (before === 1 && same.length === 1) return { state: "here", index: same[0]!, code };
  if (now.length > codes.length || same.length >= before) return { state: "unclear" };
  const others = now.flatMap((other, index) => (codes.includes(other) ? [] : [index]));
  if (now.length === codes.length && others.length === 1) return { state: "changed", index: others[0]!, code: now[others[0]!]! };
  return { state: others.length || before > 1 ? "unclear" : "gone" };
}
