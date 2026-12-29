import type { DocStore } from "../server/store.js";
import { foldCase } from "../server/store.js";
import type { AdfNode } from "./adf.js";
import type { PageLink, PageLinks } from "./links.js";

interface Unlinked {
  path: string;
  title: string;
  hash: string;
}
/** A page link whose file is not listed under that name any more. */
interface Missing {
  path: string;
  link: PageLink;
  /** What the page is called in Confluence. */
  title: string | undefined;
}
export interface Stray {
  /** Where the link is, and where its file went. */
  from: string;
  to: string;
  link: PageLink;
  /** True when only the title and some of the text say so. A person has to agree before that page is replaced. */
  isGuess: boolean;
}

/** How much of the shorter text has to be in the other one, in pairs of words. */
const RELATED = 0.5;
const FEW_WORDS = 8;
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/gu;

export const replacesPage = (title: string): string => `This replaces the page "${title}". Its own doc is gone, and this one has its title and much of its text.`;

/**
 * Finds docs that were moved or renamed without Galley. `gone` are the links whose file really is not there any more.
 * A doc that Galley itself brought in is a new page, whatever it says.
 */
export async function findStrays(store: DocStore, links: PageLinks, unlinked: readonly Unlinked[], missing: readonly Missing[]): Promise<{ strays: Stray[]; gone: Missing[]; ambiguous: Set<string> }> {
  const strays: Stray[] = [];
  const ambiguous = new Set<string>();
  let docs = [...unlinked];
  let gone: Missing[] = [];
  const match = (doc: Unlinked, { path, link }: Missing, isGuess: boolean): void => {
    strays.push({ from: path, to: doc.path, link, isGuess });
    docs = docs.filter((item) => item !== doc);
    gone = gone.filter((item) => item.path !== path);
  };
  if (missing.length === 0) return { strays, gone, ambiguous };
  for (const item of missing) {
    if (item.path.startsWith(".galley/") || (await store.isGone(item.path))) {
      gone.push(item);
      continue;
    }
    // Something is there. Either the same file with its name in other letters, or one that cannot be shown.
    for (const doc of docs.filter(({ path }) => foldCase(path) === foldCase(item.path))) if (await store.isSame(doc.path, item.path)) match(doc, item, false);
  }
  const added = await links.added();
  docs = docs.filter(({ path }) => !added.has(path));
  // The match has to be unique in both directions. Otherwise the first copy in file-name order would inherit the page.
  for (const hash of new Set(docs.map((doc) => doc.hash).filter(Boolean))) {
    const pages = gone.filter(({ link }) => link.hash === hash);
    if (!pages.length) continue;
    const copies = docs.filter((doc) => doc.hash === hash);
    if (pages.length === 1 && copies.length === 1) match(copies[0]!, pages[0]!, false);
    else for (const { path } of [...pages, ...copies]) ambiguous.add(path);
  }
  for (const item of [...gone]) {
    if (!item.title || ambiguous.has(item.path)) continue;
    const candidates = docs.filter(({ title, path }) => title === item.title && !ambiguous.has(path));
    if (!candidates.length) continue;
    const pages = gone.filter(({ title }) => title === item.title);
    if (candidates.length > 1 || pages.length > 1) {
      for (const { path } of [...pages, ...candidates]) ambiguous.add(path);
      continue;
    }
    const doc = candidates[0]!;
    if (doc.hash !== "" && (await isRelated(store, links, doc, item.link))) match(doc, item, true);
  }
  return { strays, gone, ambiguous };
}

/** Gives the docs the links of their pages. Until a person agrees, a guess stays marked as one. */
export async function keepStrays(links: PageLinks, strays: readonly Stray[]): Promise<void> {
  for (const { from, to, isGuess } of strays) await links.move(from, to, isGuess);
}

async function isRelated(store: DocStore, links: PageLinks, doc: Unlinked, link: PageLink): Promise<boolean> {
  const originals = await links.originals(link);
  if (!originals) return false; // Nobody knows what was on the page.
  const { markdown } = await store.read(doc.path);
  const text = markdown.replace(/^#\s.*$/m, "").replace(/\]\([^)]*\)/g, "]").replace(/\{kept:[^{}]*\}/gi, "");
  return shareText(text, originals.blocks.map(({ nodes }) => textOf(nodes)).join("\n"));
}

function textOf(nodes: readonly AdfNode[]): string {
  return nodes.map((node) => (node.text ?? "") + (node.content ? `${textOf(node.content)} ` : "")).join("");
}

function shareText(doc: string, page: string): boolean {
  const [ours, theirs] = [wordsIn(doc), wordsIn(page)];
  // Any two texts in one language have many single words in common, but a page of a few words has little else.
  const [first, second] = theirs.length < FEW_WORDS ? [new Set(ours), new Set(theirs)] : [pairsOf(ours), pairsOf(theirs)];
  const [small, large] = first.size < second.size ? [first, second] : [second, first];
  return small.size > 0 && [...small].filter((item) => large.has(item)).length / small.size >= RELATED;
}

function wordsIn(text: string): string[] {
  return foldCase(text).replace(NO_SPACES, " $& ").match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
}

const pairsOf = (words: readonly string[]): Set<string> => new Set(words.slice(1).map((word, index) => `${words[index]} ${word}`));
