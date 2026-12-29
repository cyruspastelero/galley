import type { Nodes, Root } from "mdast";
import { toString } from "mdast-util-to-string";
import { splitFrontmatter } from "./frontmatter.js";
import { classifyLink } from "./html.js";
import { isNestedTooDeeply } from "./nesting.js";
import { toTree } from "./parse.js";
import { withinLimit } from "./time-limit.js";

export interface PageFacts {
  /** Null when the doc takes too long to read. */
  words: number | null;
  /** "child-list" when it only lists the pages under it. "stub" when it has a few words and nothing else. */
  content: "empty" | "child-list" | "stub" | "text" | "unknown";
  /** Names of the parts only the Confluence page has. */
  kept: string[];
  /** Files it links to or shows, by path. Links out of the folder are in `unsafe`. */
  files: string[];
  unsafe: string[];
  web: string[];
  emails: string[];
  /** The latest day it mentions, as 2026-01-31. */
  newestDate: string | null;
  /** The same for docs that say the same below their titles. Empty for a stub. */
  print: string;
}

/** Fewer words than this, and no table, picture, code or kept part, is a stub. */
export const STUB_WORDS = 30;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const RICH = new Set(["table", "image", "code"]);

/** What can be counted on a page, without judging it. */
export function pageFacts(path: string, markdown: string): PageFacts {
  const { body } = splitFrontmatter(markdown);
  const read = isNestedTooDeeply(body) ? null : withinLimit(() => factsOf(path, toTree(body)));
  return read?.value ?? { words: null, content: "unknown", kept: [], files: [], unsafe: [], web: [], emails: [], newestDate: null, print: "" };
}

function factsOf(path: string, tree: Root): PageFacts {
  const texts: string[] = [];
  const [files, unsafe, web] = [new Set<string>(), new Set<string>(), new Set<string>()];
  let isRich = false;
  const visit = (node: Nodes): void => {
    if (RICH.has(node.type)) isRich = true;
    if (node.type === "text") texts.push(node.value);
    if (node.type === "link" || node.type === "image" || node.type === "definition") {
      const target = classifyLink(node.url, path);
      if (target.kind === "local" && node.url) files.add(target.path);
      else if (target.kind === "web") web.add(target.href);
      else if (target.kind === "unsafe") unsafe.add(node.url);
    }
    if ("children" in node) node.children.forEach(visit);
  };
  visit(tree);
  const title = tree.children.findIndex((node) => node.type === "heading" && node.depth === 1);
  const below = toString({ type: "root", children: tree.children.filter((_, index) => index !== title).flatMap((node) => [node, { type: "text", value: " " }]) });
  const kept = texts.flatMap((text) => [...text.matchAll(/\{kept:([^{}\n]+)\}/gi)].map((match) => match[1]!.trim()));
  const prose = below.replace(/\{kept:[^{}\n]+\}/gi, " ");
  const said = prose.replace(/\{\/?[a-z]+\}/gi, " ").replace(/\{(?:status:[a-z]+|date):([^{}]*)\}/gi, "$1");
  const words = said.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu)?.length ?? 0;
  const content = isRich || kept.length || words >= STUB_WORDS ? "text" : words ? "stub" : /\{children\}/i.test(prose) ? "child-list" : "empty";
  const all = texts.join("\n");
  return {
    words,
    content,
    kept,
    files: [...files],
    unsafe: [...unsafe],
    web: [...web].filter((href) => !/^mailto:/i.test(href)),
    emails: [...new Set([...all.matchAll(/[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{2,63}){1,4}/g)].map(([email]) => email.toLowerCase()))],
    newestDate: datesIn(all).sort().at(-1) ?? null,
    print: words >= STUB_WORDS ? below.toLowerCase().replace(/\s+/g, " ").trim() : "",
  };
}

/** Only dates that can be read in one way: 3/4/2021 is left out. */
function datesIn(text: string): string[] {
  const day = (year: string, month: number, date: string): string[] => (month >= 1 && month <= 12 && Number(date) >= 1 && Number(date) <= 31 ? [`${year}-${String(month).padStart(2, "0")}-${date.padStart(2, "0")}`] : []);
  const monthOf = (name: string): number => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
  return [
    ...[...text.matchAll(/\b((?:19|20)\d\d)-(\d\d)-(\d\d)\b/g)].flatMap(([, year, month, date]) => day(year!, Number(month), date!)),
    ...[...text.matchAll(new RegExp(`\\b(?:(\\d{1,2})(?:st|nd|rd|th)? )?${MONTH}\\.?,? ((?:19|20)\\d\\d)\\b`, "gi"))].flatMap(([, date, month, year]) => day(year!, monthOf(month!), date ?? "1")),
    ...[...text.matchAll(new RegExp(`\\b${MONTH}\\.? (\\d{1,2})(?:st|nd|rd|th)?,? ((?:19|20)\\d\\d)\\b`, "gi"))].flatMap(([, month, date, year]) => day(year!, monthOf(month!), date!)),
  ];
}
