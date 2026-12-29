import { readIconFile } from "./icon-file.js";
import { writeAttrs, type Element } from "./markup.js";

function write(element: Element | string): string {
  if (typeof element === "string") return "";
  const inside = element.children.map(write).join("");
  return inside ? `<${element.tag}${writeAttrs(element.attrs)}>${inside}</${element.tag}>` : `<${element.tag}${writeAttrs(element.attrs)}/>`;
}

/** The inside of one of our own icon files, checked by the same rules as a reader's. */
export function serializeIcon(source: string): string {
  const { attrs, children } = readIconFile(source, true);
  const { xmlns: _xmlns, viewBox: _viewBox, width: _width, height: _height, ...paints } = attrs;
  return write({ tag: "g", attrs: paints, children });
}
