import { posix } from "node:path";
import { summarize } from "../core/document.js";
import { encodePath } from "../core/html.js";
import { type AdfDoc, type AdfNode, type PlacedFile, placeAssets } from "./adf.js";
import { type Addresses, addressesIn } from "./addresses.js";
import type { Page } from "./client.js";
import { saysTheSame } from "./compare.js";
import { type Original, type Originals, pack, pairUp } from "./originals.js";
import { type BodyBlock, toPageBody } from "./page-body.js";
import { adfToMarkdown, unifyLines } from "./to-markdown.js";

export interface Source {
  page: Page;
  body: AdfDoc;
}

export interface Converted {
  markdown: string;
  lost: string[];
  originals: Originals;
  retryPictures: boolean;
}

export interface Pictures {
  paths: Map<string, string>;
  hashes: Map<string, string>;
  retry: boolean;
}

/** Only plain page links can become local paths. A preview, a particular version or an attachment list is a distinct destination. */
export function pageIdIn(href: string, site: string, direct = false): string | null {
  if (!URL.canParse(href)) return null;
  const url = new URL(href);
  if (url.hostname !== site || url.hash) return null;
  if (/\/pages\/viewpage\.action$/.test(url.pathname)) {
    if (!direct && url.searchParams.size !== 1) return null;
    return /^\d+$/.exec(url.searchParams.get("pageId") ?? "")?.[0] ?? null;
  }
  if (!direct && url.search) return null;
  return /^\/(?:wiki\/)?(?:spaces\/[^/]+\/)?pages\/(\d+)(?:\/[^/]*)?\/?$/.exec(url.pathname)?.[1] ?? null;
}

/** A relative link on a page leads somewhere on its site. Kept as it is, it would lead to a file in the docs folder. */
function absolute(href: string, pageUrl: string): string {
  if (href.startsWith("#")) return href;
  return URL.canParse(href) ? href : URL.canParse(href, pageUrl) ? new URL(href, pageUrl).href : "#";
}

interface Conversion extends Source {
  path: string;
  root: string;
  site: string;
  paths: ReadonlyMap<string, string>;
  pictures: Pictures;
}

/** Link a verified page without downloading attachments or treating any local edits as the original text. */
export function originalsForLink({ page, body }: Source, path: string, root: string, site: string) {
  const { originals, lost, markdown } = convertPage({
    page, body, path, root, site,
    paths: new Map(), pictures: { paths: new Map(), hashes: new Map(), retry: false },
  });
  return { originals, lost, markdown };
}

/** Only Markdown derived from these remote nodes can supply their block hashes. */
export function convertPage({ page, body, path, root, site, paths, pictures }: Conversion): Converted {
  const raw = body.content;
  const content = unifyLines(raw);
  const folder = posix.dirname(path);
  const { markdown, blocks: converted } = adfToMarkdown(page.title, content, {
    picture: (fileId) => pictures.paths.get(fileId) ?? null,
    link: (href) => {
      const target = paths.get(pageIdIn(absolute(href, page.url), site) ?? "");
      return target ? encodePath(posix.relative(folder, target)) : absolute(href, page.url);
    },
  });
  const ids = new Map([...paths].map(([id, file]) => [file, id]));
  const { address, targets }: Addresses = addressesIn(root, (file) => (ids.has(file) ? `${site}/${ids.get(file)}` : null), pictures.hashes);
  const { blocks, assets } = toPageBody({ path, markdown }, (file) => (ids.has(file) ? `https://${site}/wiki/pages/${ids.get(file)}` : null), address);
  const placed = new Map<number, PlacedFile>(assets.map(({ index }) => [index, { fileId: "x", collection: "x", alt: "", size: null, isDiagram: false }]));
  const pairs = pairUp(content, converted, blocks);
  let next = 0;
  const kept = pairs.map(({ blocks: own, ...pair }): Original => {
    const rebuilt = own.map((index) => blocks[index] as BodyBlock).flatMap(({ nodes }) => nodes);
    if (pair.lost.length === 0 && !survives(pair.nodes, page.url, rebuilt, placed, site)) pair.lost.push("some formatting");
    // What goes back is what Confluence sent, not the copy with its line ends made the same.
    return { ...pair, nodes: raw.slice(next, (next += pair.nodes.length)) };
  });
  const title = summarize(path, markdown, "").title;
  const lost = [...(title === page.title.replace(/\s+/g, " ").trim() ? [] : ["the exact title"]), ...kept.flatMap((block) => block.lost)];
  const originals: Originals = { format: 1, title: { page: page.title, doc: title }, targets: targets(), blocks: kept };
  // Before the doc is written: a page nested too deeply to remember fails here, and leaves nothing half done.
  pack(originals);
  return { markdown, lost: [...new Set(lost)], originals, retryPictures: pictures.retry };
}

/** Compares a block with what its Markdown turns back into. This catches losses the converter does not know about. */
function survives(content: AdfNode[], pageUrl: string, rebuilt: AdfNode[], placed: ReadonlyMap<number, PlacedFile>, site: string): boolean {
  return saysTheSame(content, placeAssets({ type: "doc", version: 1, content: rebuilt }, placed).content, (href) => {
    const address = absolute(href, pageUrl);
    return pageIdIn(address, site) ?? address;
  });
}
