import { aligned } from "./model";

/** Keep the edges in place when a repeated line is added in the middle. */
function* anchors(before: string[], after: string[]): Generator<[number, number]> {
  let start = 0;
  let left = before.length;
  let right = after.length;
  while (start < left && before[start] === after[start]) {
    yield [start, start];
    start++;
  }
  while (left > start && right > start && before[left - 1] === after[right - 1]) {
    left--;
    right--;
  }
  if (left > start && right > start) {
    // Same increasing-subsequence match as History. No quadratic table for long documents.
    const middle = aligned(before.slice(start, left), after.slice(start, right));
    for (const [old, current] of middle) yield [old + start, current + start];
  }
  while (left < before.length) yield [left++, right++];
  yield [before.length, after.length];
}

/** Repeated words and blank lines can match different occurrences. Keep equal pairs between anchors too. */
function* matches(before: string[], after: string[]): Generator<[number, number]> {
  let left = 0;
  let right = 0;
  for (const [endLeft, endRight] of anchors(before, after)) {
    while (left < endLeft && right < endRight) {
      if (before[left] === after[right]) yield [left, right];
      left++;
      right++;
    }
    yield [endLeft, endRight];
    left = endLeft + 1;
    right = endRight + 1;
  }
}

function lines(body: string) {
  const text = body.split(/\r\n?|\n/);
  if (text.at(-1) === "") text.pop();
  return text;
}

export interface DiffRow {
  before?: string;
  after?: string;
  left?: number;
  right?: number;
  change?: number;
}

/** Missing cells differ from empty lines. The first row is the title, outside the body line count. */
export function pageDiff(beforeTitle: string, afterTitle: string, before: string, after: string) {
  const old = lines(before);
  const current = lines(after);
  const titleChanged = beforeTitle !== afterTitle;
  const starts = titleChanged ? [0] : [];
  const rows: DiffRow[] = [{ before: beforeTitle, after: afterTitle, left: 0, right: 0, change: titleChanged ? 0 : undefined }];
  let left = 0;
  let right = 0;
  let removed = 0;
  let added = 0;
  for (const [endLeft, endRight] of matches(old, current)) {
    if (left < endLeft || right < endRight) {
      const change = starts.length;
      starts.push(rows.length);
      removed += endLeft - left;
      added += endRight - right;
      while (left < endLeft || right < endRight) {
        const row: DiffRow = { change };
        if (left < endLeft) {
          row.before = old[left];
          row.left = ++left;
        }
        if (right < endRight) {
          row.after = current[right];
          row.right = ++right;
        }
        rows.push(row);
      }
    }
    if (left < old.length) {
      rows.push({ before: old[left], after: current[right], left: left + 1, right: right + 1 });
      left++;
      right++;
    }
  }
  return { rows, starts, added, removed, titleChanged };
}

export interface Part {
  text: string;
  changed: boolean;
}

function append(parts: Part[], text: string, changed: boolean) {
  if (!text) return;
  const last = parts.at(-1);
  if (last?.changed === changed) last.text += text;
  else parts.push({ text, changed });
}

const words = (line: string) => line.match(/[\p{L}\p{M}\p{N}_]+|\s+|\S/gu) ?? [];

/** Very long or dense lines keep their row highlight without creating thousands of inline marks. */
export function wordChanges({ before, after }: DiffRow) {
  if (!before || !after || before === after || before.length + after.length > 4096) return;
  const old = words(before);
  const current = words(after);
  if (old.length + current.length > 512) return;
  const removed: Part[] = [];
  const added: Part[] = [];
  let left = 0;
  let right = 0;
  for (const [endLeft, endRight] of matches(old, current)) {
    append(removed, old.slice(left, endLeft).join(""), true);
    append(added, current.slice(right, endRight).join(""), true);
    if (endLeft === old.length) break;
    append(removed, old[endLeft]!, false);
    append(added, current[endRight]!, false);
    left = endLeft + 1;
    right = endRight + 1;
  }
  return { removed, added };
}
