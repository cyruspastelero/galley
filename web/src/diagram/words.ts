/** Words as a person types them, and as Mermaid needs them inside quotes. */

const NAMED: Record<string, string> = { quot: '"', amp: "&", lt: "<", gt: ">", apos: "'", nbsp: "\u00a0" };
/** A character that Mermaid would read as something else, or that would end the label. */
const SPECIAL = /["<\\`]|#(?=\w+;)|&(?=#?\w+;)|\$(?=\$)|(?<=\$)\$|%(?=%)|(?<=%)%|(?<=\b(?:sketch|fa[bdklrs]?)):/g;
const BREAK = /<br\s*\/?>/gi;
const escape = (character: string) => NAMED_CODES[character] ?? `#${character.codePointAt(0)};`;
const NAMED_CODES: Record<string, string> = { '"': "#quot;", "<": "#lt;", "&": "#amp;" };

export function encode(words: string, isMarkdown = false) {
  const clean = words.replace(/\r\n?/g, "\n").replace(/[\x00-\x09\x0b-\x1f\x7f\u2028\u2029]/g, " ").trim();
  const safe = isMarkdown ? clean.replace(/["`<]|#(?=\w+;)/g, escape) : clean.replace(SPECIAL, escape);
  return safe.replaceAll("\n", "<br/>");
}

/** How Mermaid's parser reports a label that was written as `source`. */
export function asRead(source: string) {
  return source.replace(/#(\w+);/g, (_, code: string) => (/^\d+$/.test(code) ? `&#${code};` : `&${code};`)).trim();
}

/** The words a person sees in a label. Null when it holds formatting that plain words would lose. */
export function decode(label: string, isMarkdown = false): string | null {
  const text = label.replace(BREAK, "\n").replace(isMarkdown ? /$^/ : /\\n/g, "\n");
  if (/<\/?[a-z][^>]*>|\$\$/i.test(text)) return null;
  return text.replace(/&(?:#(\d{1,7})|(\w+));/g, (_, code: string | undefined, name: string) => {
    if (code) return Number(code) <= 0x10ffff ? String.fromCodePoint(Number(code)) : "";
    return NAMED[name] ?? `#${name};`;
  });
}

const PREFIX = /^\s*(?:sketch:[a-z][a-z0-9-]*(?:[ \t]+|\s*<br\s*\/?>\s*|\s*$)|fa[bdklrs]?:fa-[\w-]+(?:\s+|$))/;

/** A label starts with its icon or screen, then come the words. */
export function splitLabel(label: string) {
  const prefix = PREFIX.exec(label)?.[0] ?? "";
  return { prefix, icon: prefix.replace(/<br\s*\/?>/i, "").trim(), words: label.slice(prefix.length) };
}
