import { escapeHtml } from "../core/escape.js";
import { type Element, MarkupError, readXml } from "../core/markup.js";

export { type Element, MarkupError } from "../core/markup.js";

/** Reads well-formed SVG. Anything else is refused instead of repaired. */
export function readMarkup(source: string): Element {
  const root = readXml(source, "SVG");
  if (root.tag !== "svg") throw new MarkupError("It must hold one <svg>.");
  return root;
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
