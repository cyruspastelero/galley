export interface Element {
  tag: string;
  attrs: Record<string, string>;
  children: (Element | string)[];
}

export class MarkupError extends Error {}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const NAME = "[\\p{L}_][\\p{L}\\p{N}_:.-]*";
const TOKEN = new RegExp(`<!--[\\s\\S]*?-->|<\\?[\\s\\S]*?\\?>|<(/?)(${NAME})((?:\\s+${NAME}\\s*=\\s*(?:"[^"]*"|'[^']*'))*)\\s*(/?)>|([^<]+)`, "yu");
const ATTRIBUTE = new RegExp(`(${NAME})\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "gu");
const MAX_DEPTH = 200;

function decode(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w+));/gi, (whole, decimal: string, hex: string, name: string) => {
    if (name) return ENTITIES[name] ?? whole;
    const code = decimal ? Number(decimal) : Number.parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

/**
 * Reads well-formed XML with one element at the top. Anything else, such as a doctype or an entity of its own, is refused
 * instead of repaired. `kind` is what the message calls it. `budget` counts down for every element, attribute and text, because
 * each takes far more memory than it takes in the file.
 */
export function readXml(source: string, kind = "XML", budget = { parts: Number.POSITIVE_INFINITY }): Element {
  const spend = (): void => {
    if ((budget.parts -= 1) < 0) throw new MarkupError("It is too large: it has too many parts.");
  };
  const top: Element = { tag: "", attrs: {}, children: [] };
  const open = [top];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < source.length) {
    const from = TOKEN.lastIndex;
    const match = TOKEN.exec(source);
    if (!match) throw new MarkupError(`It is not valid ${kind} near line ${source.slice(0, from).split("\n").length}.`);
    spend();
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
    for (const [, name = "", double, single] of attributes.matchAll(ATTRIBUTE)) {
      spend();
      attrs[name] = decode(double ?? single ?? "");
    }
    const element: Element = { tag, attrs, children: [] };
    parent.children.push(element);
    if (!isEmpty) open.push(element);
    if (open.length > MAX_DEPTH) throw new MarkupError("It is nested too deeply.");
  }
  if (open.length > 1) throw new MarkupError(`<${open.at(-1)!.tag}> is never closed.`);
  const roots = top.children.filter((child) => typeof child !== "string");
  if (roots.length !== 1) throw new MarkupError(`It must hold one element, not ${roots.length}.`);
  return roots[0]!;
}
