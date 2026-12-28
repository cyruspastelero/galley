/** Width of the text on a Confluence page, in pixels. */
export const PAGE_WIDTH = 760;
export const WIDE_WIDTH = 960;
const MAX_WIDTH = 1800;
const MIN_COLUMN = 48;
/** Confluence's padding on both sides of a cell, plus its border. */
const CELL_PADDING = 28;
/** Generous, because a word that breaks in the middle looks worse than a little space. */
const CHARACTER = 9;
/** Past this a column wraps, which is easier to read than one long line. */
const LONGEST_LINE = 420;
const LONGEST_WORD = 240;
/** From this many columns on, a table reads better wide. */
const MANY_COLUMNS = 5;
const WIDE_LETTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Emoji_Presentation}]/gu;
/** Stands in for a picture: it can shrink, but wants as much room as a long text. */
const PICTURE = "picture ".repeat(8);

/** What a cell needs room for. A status, a date and code are drawn with padding, and the first two never wrap. */
export function cellText(html: string, hasPicture: boolean): string {
  const text = html
    .replace(/<span data-node-type="(?:status|date)"[^>]*>([^<]*)<\/span>/g, (_, label: string) => `${label.replaceAll(" ", "\u00a0")}\u00a0\u00a0`)
    .replace(/<code>/g, "x")
    .replace(/<br>/g, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&#?\w+;/g, "x");
  return hasPicture ? `${text} ${PICTURE}` : text;
}

/**
 * Confluence gives every column the same width unless told otherwise. These follow the text. `rows` holds plain text.
 * Empty when there are more columns than a page can hold, which leaves the sizes to Confluence.
 */
export function columnWidths(rows: string[][]): number[] {
  const columns = Array.from({ length: rows[0]?.length ?? 0 }, (_, index) => measure(rows.map((row) => row[index] ?? "")));
  if (columns.length === 0 || columns.length * MIN_COLUMN > MAX_WIDTH) return [];
  const smallest = total(columns.map(({ least }) => least));
  const wanted = total(columns.map(({ best }) => best));
  const isWide = columns.length >= MANY_COLUMNS && wanted > PAGE_WIDTH;
  const width = Math.min(MAX_WIDTH, Math.max(isWide ? WIDE_WIDTH : PAGE_WIDTH, smallest));
  if (smallest >= width) return fit(columns.map(({ least }) => least), width);
  // Every column gets its longest word first. The rest goes where the text is.
  const extra = columns.map(({ least, best }) => best - least + 1);
  const share = (width - smallest) / total(extra);
  return fit(columns.map(({ least }, index) => least + (extra[index] ?? 0) * share), width);
}

function measure(cells: string[]): { least: number; best: number } {
  const longest = (texts: string[]): number => texts.reduce((most, text) => Math.max(most, letters(text)), 0) * CHARACTER + CELL_PADDING;
  const least = Math.max(MIN_COLUMN, Math.min(LONGEST_WORD, longest(cells.flatMap((cell) => cell.split(/[ \t\n]+/)))));
  return { least, best: Math.max(least, Math.min(LONGEST_LINE, longest(cells))) };
}

function letters(text: string): number {
  return text.length + (text.match(WIDE_LETTER) ?? []).filter((letter) => letter.length === 1).length;
}

/** Whole pixels that add up to `width`, with no column under the minimum. */
function fit(widths: number[], width: number): number[] {
  const spare = Math.max(0, width - MIN_COLUMN * widths.length);
  const over = widths.map((value) => value - MIN_COLUMN);
  const scale = total(over) > 0 ? spare / total(over) : 0;
  const rounded = over.map((value) => MIN_COLUMN + Math.floor(value * scale));
  const widest = rounded.indexOf(Math.max(...rounded));
  return rounded.map((value, index) => (index === widest ? value + Math.max(0, width - total(rounded)) : value));
}

function total(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0);
}
