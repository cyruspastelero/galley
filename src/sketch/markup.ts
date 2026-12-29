import { escapeHtml } from "../core/escape.js";

export interface Element {
  tag: string;
  attrs: Record<string, string>;
  children: (Element | string)[];
}

export class MarkupError extends Error {}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const NAME = "[A-Za-z_][\\w:.-]*";
const TOKEN = new RegExp(`<!--[\\s\\S]*?-->|<\\?[\\s\\S]*?\\?>|<(/?)(${NAME})((?:\\s+${NAME}\\s*=\\s*(?:"[^"]*"|'[^']*'))*)\\s*(/?)>|([^<]+)`, "y");
const ATTRIBUTE = new RegExp(`(${NAME})\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "g");
const MAX_DEPTH = 200;

function decode(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w+));/gi, (whole, decimal: string, hex: string, name: string) => {
    if (name) return ENTITIES[name] ?? whole;
    const code = decimal ? Number(decimal) : Number.parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

/** Reads well-formed SVG. Anything else, such as a doctype, is refused instead of repaired. */
export function readMarkup(source: string): Element {
  const top: Element = { tag: "", attrs: {}, children: [] };
  const open = [top];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < source.length) {
    const from = TOKEN.lastIndex;
    const match = TOKEN.exec(source);
    if (!match) throw new MarkupError(`It is not valid SVG near line ${source.slice(0, from).split("\n").length}.`);
    const [, isClosing, tag, attributes = "", isEmpty, text] = match;
    const parent = open.at(-1)!;
    if (text !== undefined) parent.children.push(decode(text));
    if (tag === undefined) continue;
    if (isClosing) {
      if (parent.tag !== tag || open.length === 1) throw new MarkupError(`It has a </${tag}> without its opening tag.`);
      open.pop();
      continue;
    }
    const attrs: Record<string, string> = Object.create(null);
    for (const [, name = "", double, single] of attributes.matchAll(ATTRIBUTE)) attrs[name] = decode(double ?? single ?? "");
    const element: Element = { tag, attrs, children: [] };
    parent.children.push(element);
    if (!isEmpty) open.push(element);
    if (open.length > MAX_DEPTH) throw new MarkupError("It is nested too deeply.");
  }
  if (open.length > 1) throw new MarkupError(`<${open.at(-1)!.tag}> is never closed.`);
  const roots = top.children.filter((child) => typeof child !== "string");
  if (roots.length !== 1 || roots[0]!.tag !== "svg") throw new MarkupError("It must hold one <svg>.");
  return roots[0]!;
}

export function writeAttrs(attrs: Record<string, string | number | undefined>): string {
  return Object.entries(attrs)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => ` ${name}="${escapeHtml(String(value))}"`)
    .join("");
}

/** What a finished drawing may hold. Links are unwrapped and pictures dropped, so a drawing never asks the network for anything. */
const DRAWN = new Set(["svg", "g", "path", "rect", "circle", "ellipse", "line", "polygon", "polyline", "text", "tspan", "title", "desc", "defs", "clipPath", "linearGradient", "radialGradient", "stop"]);

export function isDrawn(tag: string): boolean {
  return DRAWN.has(tag);
}

/** Copies an element as it is, without its links, pictures and anything else that is not a drawing. */
export function copySafely(element: Element): string {
  const inside = element.children.map((child) => (typeof child === "string" ? escapeHtml(child) : copySafely(child))).join("");
  if (element.tag === "a") return inside;
  return isDrawn(element.tag) ? `<${element.tag}${writeAttrs(safeAttrs(element.attrs))}>${inside}</${element.tag}>` : "";
}

/** What lets the app tell which box, arrow or group of the diagram's text an element belongs to. */
export function identity(attrs: Record<string, string>): Record<string, string | undefined> {
  return attrs["data-id"] === undefined ? {} : { class: attrs["class"], "data-id": attrs["data-id"], "data-ast": attrs["data-ast"] };
}

export function safeAttrs(attrs: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(attrs).filter(([name, value]) => !/^on|href|^src$/i.test(name) && !/url\(\s*["']?(?!#)|expression|javascript:|@import/i.test(value)),
  );
}
