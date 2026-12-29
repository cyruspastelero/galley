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
import { type Addition, findLosses } from "./losses.js";
import { belongsToPage, copyOf, describeLosses, hasFile, kindOf, type Loss, type Original, type Originals } from "./originals.js";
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
  /** Parts only Confluence can show, whose lines were plainly deleted from the doc. */
  removed: string[];
  /** True when a picture may be gone from the page because its block changed. */
  losesPicture: boolean;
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
  const additions: Addition[] = [
    ...rebuilt.map(({ source, notes }) => ({ source: source || notes.map(({ message }) => message).join(" ") })),
    ...(originals && originals.title.doc !== doc.title ? [{ source: `${body.titleSource} ${doc.title}`, before: originals.title.doc }] : []),
    { source: body.hidden.replaceAll("<!-- -->", ""), isHidden: true },
  ];
  const lost = [...findLosses(usable, kept, { changed: new Set(changed), unclear: new Set(unclear) }, additions), ...(isSamePage ? [] : leftBehind(known))];
  const removed = usable.filter(({ nodes }, index) => !kept.has(index) && !lost.some((loss) => loss.nodes === nodes)).flatMap(({ lost: names }) => names);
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
    losses: [...describeLosses(lost), ...emptyPlaceholders(rebuilt, lost)],
    removed: [...new Set(removed)].filter((name) => name !== "inline comments"),
    losesPicture: isSamePage && (!originals || usable.some(({ nodes }, index) => !kept.has(index) && hasFile(nodes))),
    finish,
  };
}

/** The name in the note about a placeholder, in quotes. Null for any other note. */
function nameInNote({ message }: Note): string | null {
  const [name = "", rest] = message.split(` ${ONLY_IN_CONFLUENCE}`);
  return rest === undefined ? null : name;
}

function aboutRebuilt(note: Note): Note {
  const name = nameInNote(note);
  return name === null ? note : { ...note, level: "warning", message: `${name} could not be kept, so the page only shows its name.` };
}

/** True when an import of the page would write this block again. */
function isWhole(nodes: AdfNode[], source: string, link: (href: string) => string): boolean {
  const { markdown } = adfToMarkdown("", nodes, { picture: () => null, link });
  return markdown.slice(markdown.indexOf("\n")).trim() === source.trim();
}

/** Parts that belong to the page the doc came from, when it becomes another one. */
function leftBehind(originals: Original[]): Loss[] {
  return originals.filter(({ nodes, lost }) => lost.length && nodes.some(belongsToPage)).map((original): Loss => ({ ...original, reason: "other-page" }));
}

/** Placeholders in a new block stand for nothing. Those of a part that is already named as lost are left out. */
function emptyPlaceholders(rebuilt: BodyBlock[], losses: Loss[]): string[] {
  const named = losses.flatMap(({ lost }) => lost).map((name) => name.replace(/^an? /, "").toLowerCase());
  const names = rebuilt.flatMap(({ notes }) => notes.map(nameInNote)).filter((name) => name !== null);
  return [...new Set(names)]
    .filter((name) => !named.includes(name.toLowerCase().replace(/^"|( \d+)?"$/g, "")))
    .map((name) => `${name} cannot be put in the block it is in now. The page would only show its name.`);
}
