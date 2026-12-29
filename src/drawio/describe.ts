import type { Arrow, DrawioPage } from "./types.js";

const count = (amount: number, one: string, many = `${one}s`): string => `${amount} ${amount === 1 ? one : many}`;
const quote = (words: string): string => (words ? `"${words}"` : "(no words)");

/** What a file says must not be able to start a line of its own, which could look like a result of Galley. */
export const oneLine = (text: string): string => text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ");

/** A page in lines of text, for an agent to read and to check a new diagram against. */
export function describePage({ name, boxes, groups, arrows, texts, unread, problems }: DrawioPage): string {
  if (unread) return oneLine(`Page "${name}": ${unread}`);
  const width = Math.min(32, Math.max(0, ...[...boxes, ...groups].map(({ id }) => id.length)));
  const hidden = ({ isHidden }: { isHidden?: true }): string => (isHidden ? "  (hidden)" : "");
  const place = (group: string | null): string => (group ? `  in ${group}` : "");
  const section = (title: string, lines: string[]): string[] => (lines.length ? ["", title, ...lines.map((line) => `  ${line}`)] : []);
  return [
    `Page "${name}": ${count(boxes.length, "box", "boxes")}, ${count(groups.length, "group")}, ${count(arrows.length, "arrow")}`,
    ...section("Boxes", boxes.flatMap((box) => [
      `${box.id.padEnd(width)}  ${quote(box.words)}  ${box.shape}${place(box.group)}${box.layer ? `  layer "${box.layer}"` : ""}${box.link ? `  link ${box.link}` : ""}${hidden(box)}`,
      ...(box.rows ?? []).map((row) => `  - ${row}`),
    ])),
    ...section("Groups", groups.map((group) => `${group.id.padEnd(width)}  ${quote(group.words)}  ${group.kind}${place(group.group)}${group.isByPosition ? "  (its boxes only lie on top of it)" : ""}${hidden(group)}`)),
    ...section("Arrows", arrows.map((arrow) => describeArrow(arrow) + hidden(arrow))),
    ...section("Loose text", texts.map((text) => quote(text.words) + place(text.group) + hidden(text))),
    ...section("Not clear in the file", problems),
  ].map(oneLine).join("\n");
}

function describeArrow({ from, to, words, line, heads, nearFrom, nearTo, fromRow, toRow, marks, ends }: Arrow): string {
  const end = (box: string | null, near: string | undefined, row: string | undefined): string => (box ?? (near ? `(loose, close to ${near})` : "(loose)")) + (row ? ` [${row}]` : "");
  const sign = { end: "->", both: "<->", none: "--" }[heads];
  return `${end(from, nearFrom, fromRow)} ${sign} ${end(to, nearTo, toRow)}${words ? `  "${words}"` : ""}${marks ? `  ${marks}` : ""}${line === "dashed" ? "  dashed" : ""}${ends ? `  ends in ${ends}` : ""}`;
}
