import { posix } from "node:path";
import { confluence } from "../core/dialects/confluence.js";
import type { Dialect } from "../core/dialect.js";
import { markerFor } from "../core/dialect.js";
import { buildPageBlocks, type PageBlock } from "../core/document.js";
import { encodePath, escapeHtml } from "../core/html.js";
import { ONLY_IN_CONFLUENCE } from "../core/render.js";
import type { Asset, Doc, Note } from "../core/types.js";
import { type AdfDoc, type AdfNode, assetLink, assetsIn, blocksToAdf, type PlacedFile, placeAssets } from "./adf.js";
import { align } from "./align.js";
import { belongsToPage, copyOf, describeLosses, kindOf, type Loss, type Original, type Originals, textOf } from "./originals.js";
import { adfToMarkdown, titleLine } from "./to-markdown.js";

export const NOT_A_PAGE_YET = "is not a Confluence page yet";

export interface BodyBlock extends PageBlock {
  nodes: AdfNode[];
}
export interface PageBody {
  adf: AdfDoc;
  blocks: BodyBlock[];
  isFormatted: boolean;
  assets: Asset[];
  notes: Note[];
  /** The notes that are not about one block. */
  docNotes: Note[];
  titleSource: string;
  hidden: string;
}

/**
 * Pictures are links to `assetLink(n)` until `placeAssets` swaps them for uploaded files. `address` names the file a link
 * leads to, for telling later whether the block still says the same.
 */
export function toPageBody({ path, markdown }: Pick<Doc, "path" | "markdown">, pageUrl: (path: string) => string | null, address = (file: string): string => file): PageBody {
  const dialect: Dialect = {
    ...confluence,
    asset: (asset) => `<a href="${assetLink(asset.index)}">${escapeHtml(markerFor(asset))}</a>`,
    resolveLocal: pageUrl,
  };
  const { blocks, notes, ...page } = buildPageBlocks(path, markdown, dialect, address);
  const nodes = blocksToAdf(blocks.map(({ html }) => html));
  const built = blocks.map((block, index) => ({ ...block, nodes: nodes[index] ?? [] }));
  const content = built.length ? built.flatMap((block) => block.nodes) : (blocksToAdf([""])[0] ?? []);
  return { ...page, adf: { type: "doc", version: 1, content }, blocks: built, docNotes: notes, notes: [...notes, ...blocks.flatMap((block) => block.notes)] };
}

/** Links to docs that are not pages. */
export function countUnlinked(doc: Pick<Doc, "path" | "markdown">, isPage: (path: string) => boolean): number {
  return countIn(toPageBody(doc, (path) => (isPage(path) ? "https://galley.invalid/" : null)).notes);
}

function countIn(notes: Note[]): number {
  return notes.filter(({ message }) => message.includes(NOT_A_PAGE_YET)).length;
}

export interface DraftSource {
  doc: Pick<Doc, "path" | "markdown" | "title">;
  /** Null when Galley has nothing from the page. Then every block is built from Markdown. */
  originals: Originals | null;
  /** False when the doc becomes another page than the one it came from. */
  isSamePage: boolean;
  /** Web addresses of the docs that are pages, by path. */
  pages: ReadonlyMap<string, string>;
  address: (path: string) => string;
  /** What `address` answered for pages and pictures. Read once the body is built. */
  targets: () => Record<string, string>;
}

/** A page about to be written: originals where nothing changed, and blocks built from Markdown everywhere else. */
export interface Draft {
  title: string;
  isFormatted: boolean;
  /** The pictures and diagrams that have to be sent. */
  assets: Asset[];
  notes: Note[];
  unlinked: number;
  /** What the page would lose, one line for each block. `summarizeLosses` makes a message of them. */
  losses: string[];
  finish(files: ReadonlyMap<number, PlacedFile>): Finished;
}
export interface Finished {
  content: AdfNode[];
  originals: Originals;
  lost: string[];
  /** The page holds everything the doc does. */
  isWhole: boolean;
}

export function draftPage({ doc, originals, isSamePage, pages, address, targets }: DraftSource): Draft {
  const body = toPageBody(doc, (path) => pages.get(path) ?? null, address);
  const known = originals?.blocks ?? [];
  const usable = isSamePage ? known : known.filter(({ nodes }) => !nodes.some(belongsToPage));
  const { parts, changed, unclear } = align(
    usable.map((original) => ({ prints: original.prints, kind: kindOf(original) })),
    body.blocks.map(({ print }) => print),
  );
  const kept = new Set(parts.flatMap((part) => (part.type === "original" ? [part.index] : [])));
  const isRebuilt = new Set(parts.flatMap((part) => (part.type === "block" ? [part.index] : [])));
  const rebuilt = body.blocks.filter((_, index) => isRebuilt.has(index));
  const waiting = new Set(assetsIn(rebuilt.flatMap(({ nodes }) => nodes)));
  const title = originals && originals.title.doc === doc.title ? originals.title.page : doc.title;
  const isPageHere = new Map([...pages].map(([path, url]) => [url, path]));
  const linkHere = (href: string): string => {
    const path = isPageHere.get(href);
    return path ? encodePath(posix.relative(posix.dirname(doc.path), path)) : href;
  };

  const finish = (files: ReadonlyMap<number, PlacedFile>): Finished => {
    const blocks = parts.map((part): Original => {
      if (part.type === "original") {
        const original = usable[part.index] as Original;
        return part.isCopy ? { ...original, nodes: copyOf(original.nodes), lost: original.lost.filter((name) => name !== "inline comments") } : original;
      }
      const { nodes, print, source } = body.blocks[part.index] as BodyBlock;
      const isComplete = assetsIn(nodes).every((index) => files.has(index));
      const placed = placeAssets({ type: "doc", version: 1, content: nodes }, files).content;
      // An unfinished block gets a hash no block has, so the next publish builds it again.
      return { nodes: placed, prints: [isComplete ? print : "unfinished"], lost: [], isWhole: isComplete && isWhole(placed, source, linkHere) };
    });
    const content = blocks.flatMap(({ nodes }) => nodes);
    const isTitleWhole = body.titleSource === titleLine(doc.title) || title !== doc.title;
    return {
      content: content.length ? content : body.adf.content,
      originals: { format: 1, title: { page: title, doc: doc.title }, targets: targets(), blocks },
      lost: [...new Set([...(title === doc.title ? [] : ["the exact title"]), ...blocks.flatMap(({ lost }) => lost)])],
      isWhole: isTitleWhole && !body.hidden.replaceAll("<!-- -->", "").trim() && blocks.every((block) => block.isWhole),
    };
  };
  return {
    title,
    isFormatted: body.isFormatted,
    assets: body.assets.filter(({ index }) => waiting.has(index)),
    // A block that goes back as it was only misses links that could not be made the last time either.
    notes: [...body.docNotes, ...body.blocks.flatMap(({ notes }, index) => (isRebuilt.has(index) ? notes.map(aboutRebuilt) : notes.filter(({ message }) => message.includes(NOT_A_PAGE_YET))))],
    unlinked: countIn(body.notes),
    losses: describeLosses(findLosses(usable, known, new Set(changed), new Set(unclear), kept, rebuilt)),
    finish,
  };
}

function aboutRebuilt(note: Note): Note {
  const [name, rest] = note.message.split(` ${ONLY_IN_CONFLUENCE}`);
  return rest === undefined ? note : { ...note, level: "warning", message: `${name} could not be kept, so the page only shows its name.` };
}

/** True when an import of the page would write this block again. */
function isWhole(nodes: AdfNode[], source: string, link: (href: string) => string): boolean {
  const { markdown } = adfToMarkdown("", nodes, { picture: () => null, link });
  return markdown.slice(markdown.indexOf("\n")).trim() === source.trim();
}

function findLosses(usable: Original[], known: Original[], changed: ReadonlySet<number>, unclear: ReadonlySet<number>, kept: ReadonlySet<number>, rebuilt: BodyBlock[]): Loss[] {
  const newWords = rebuilt.map(({ nodes }) => wordsIn(nodes));
  const losses = usable.map((original, index): Loss | null => {
    if (original.lost.length === 0) return null;
    if (unclear.has(index)) return { ...original, reason: "unclear" };
    return changed.has(index) || (!kept.has(index) && isRewritten(original, newWords)) ? { ...original, reason: "changed" } : null;
  });
  const elsewhere = (usable === known ? [] : known.filter(({ nodes }) => nodes.some(belongsToPage))).filter((original) => original.lost.length).map((original): Loss => ({ ...original, reason: "other-page" }));
  return [...losses.filter((loss) => loss !== null), ...elsewhere];
}

const MOST_WORDS = 2000;
const wordsIn = (nodes: AdfNode[]): Set<string> => new Set((textOf(nodes).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, MOST_WORDS));

/** A block can be edited and moved at once. Then it is gone from its old place, but a new block has most of its words. */
function isRewritten({ nodes }: Original, others: Set<string>[]): boolean {
  const words = wordsIn(nodes);
  if (words.size === 0) return false;
  return others.some((other) => [...words].filter((word) => other.has(word)).length * 2 >= words.size);
}
