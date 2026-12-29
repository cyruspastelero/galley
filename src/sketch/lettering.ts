import { PATRICK_HAND } from "./assets.generated.js";

/** Characters the pen's font lacks are drawn in the reader's own system font, which is always readable. */
export const FONT_STACK = '"Patrick Hand", system-ui, "Helvetica Neue", Arial, sans-serif';
export const FONT_SIZE = 18;
export const LABEL_SIZE = 16;
/** Thousandths of an em. Wide enough for system fonts, so Greek, Cyrillic or Thai never spills out of its box. */
const FALLBACK_ADVANCE = 640;
const FALLBACK_FROM = 0x100;
const FALLBACK_TO = 0x2e7f;

/** How wide each letter is, so Mermaid measures labels the same way in the browser and on the command line. */
export const fontTable = {
  format: 2 as const,
  family: "patrick hand",
  ...PATRICK_HAND.metrics,
  ranges: [{ from: FALLBACK_FROM, to: FALLBACK_TO, regular: FALLBACK_ADVANCE.toString(36).padStart(2, "0").repeat(FALLBACK_TO - FALLBACK_FROM + 1) }],
};

export const fontFace = `@font-face{font-family:"Patrick Hand";src:url("data:font/woff2;base64,${PATRICK_HAND.woff2}") format("woff2")}`;

const LAST_ASCII = 0x7e;
const FIRST_LATIN1 = 0xa0;

function advance(character: string): number {
  const code = character.codePointAt(0)!;
  const index = code <= LAST_ASCII ? code - 0x20 : code >= FIRST_LATIN1 && code <= 0xff ? code - FIRST_LATIN1 + LAST_ASCII - 0x1f : -1;
  if (index >= 0) return Number.parseInt(PATRICK_HAND.metrics.regular.slice(index * 2, index * 2 + 2), 36);
  return code >= 0x1100 ? 1000 : FALLBACK_ADVANCE;
}

export function textWidth(text: string, size: number): number {
  return ([...text].reduce((total, character) => total + (character < " " ? 0 : advance(character)), 0) * size) / 1000;
}
