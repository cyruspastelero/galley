/** Words that Mermaid reads as its own. */
const TAKEN = ["end", "graph", "flowchart", "subgraph", "swimlane", "class", "classdef", "click", "style", "linkstyle", "default", "direction", "href", "call", "interpolate", "acctitle", "accdescr"];
const MOST_WORDS = 4;
const MOST_CHARS = 32;

/** Gives every box a short name made from its words, such as `placeOrder`, for arrows to refer to. */
export class Names {
  private readonly used = new Set(TAKEN);
  private readonly counts = new Map<string, number>();

  add(words: string, fallback: string): string {
    const base = this.nameFrom(words) || this.nameFrom(fallback) || "box";
    let count = this.counts.get(base) ?? 1;
    let name = count === 1 ? base : `${base}${count}`;
    while (this.used.has(name.toLowerCase())) name = `${base}${(count += 1)}`;
    this.counts.set(base, count + 1);
    this.used.add(name.toLowerCase());
    return name;
  }

  private nameFrom(words: string): string {
    const parts = words.slice(0, 200).normalize("NFKD").replace(/[\p{M}'’]/gu, "").match(/[A-Za-z0-9]+/g)?.slice(0, MOST_WORDS) ?? [];
    const [first = "", ...rest] = parts.map((part) => part.toLowerCase());
    const name = first + rest.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("");
    return (/^\d/.test(name) ? `n${name}` : name).slice(0, MOST_CHARS);
  }
}
