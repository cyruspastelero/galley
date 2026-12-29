import { createRequire } from "node:module";

/** Labels longer than this are cut, and the reader is told. */
export const MOST_LABEL_CHARS = 20_000;
const require = createRequire(import.meta.url);
const BREAKS = /<(?:br|hr|\/?(?:div|p|li|ul|ol|tr|table|h[1-6]|blockquote|pre))\b[^>]*>/gi;
const CELL_END = /<\/t[dh]\s*>/gi;
/** Without `html=1`, draw.io shows `List<String>` as it is written. Old files hold formatting there all the same. */
const HTML = /<\/?(?:b|i|u|br|hr|p|div|span|font|strong|em|h[1-6]|ul|ol|li|table|t[rdh])\b[^<>]*>/i;

let holder: { innerHTML: string; content: { textContent: string | null; querySelectorAll(selector: string): Iterable<{ remove(): void }> } } | null = null;

/** jsdom takes a moment to load, and most labels do not need it. Text in a template is never run, loaded or shown. */
function textIn(html: string): string {
  if (!holder) {
    const { JSDOM } = require("jsdom") as typeof import("jsdom");
    holder = new JSDOM("").window.document.createElement("template");
  }
  holder.innerHTML = html;
  for (const hidden of holder.content.querySelectorAll("script, style, title")) hidden.remove();
  return holder.content.textContent ?? "";
}

/** The words of a label on one line, without any HTML. */
export function wordsOf(label: string, isHtml: boolean): string {
  const source = label.slice(0, MOST_LABEL_CHARS);
  const isMarkup = isHtml ? /[<&]/.test(source) : HTML.test(source);
  const text = isMarkup ? textIn(source.replace(BREAKS, "$& ").replace(CELL_END, "$& ")) : source;
  // Zero-width characters are left behind by the editor, and hide differences.
  return text.replace(/[\u200b-\u200d\u2060\ufeff\u00ad]/g, "").replace(/[\s\p{Cc}]+/gu, " ").trim();
}
