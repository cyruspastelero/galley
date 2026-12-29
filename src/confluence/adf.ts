import { createRequire } from "node:module";
import type { ImageSize } from "../core/image-size.js";
import { PAGE_WIDTH, WIDE_WIDTH } from "../core/table-width.js";

export interface AdfNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: AdfNode[];
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  text?: string;
}
export interface AdfDoc extends AdfNode {
  type: "doc";
  version: 1;
  content: AdfNode[];
}

// Both packages must load the same CommonJS copy of prosemirror-model. They are large, so only publishing loads them.
const require = createRequire(import.meta.url);

/** Turns Galley's Confluence HTML into a page body, using the schema and nesting rules of Atlassian's own editor. */
export function htmlToAdf(html: string): AdfDoc {
  return { type: "doc", version: 1, content: blocksToAdf([html])[0] ?? [] };
}

/** The same for each block by itself. */
export function blocksToAdf(blocks: string[]): AdfNode[][] {
  const { JSDOM } = require("jsdom") as typeof import("jsdom");
  const { DOMParser } = require("prosemirror-model") as typeof import("prosemirror-model");
  const { defaultSchema } = require("@atlaskit/adf-schema/schema-default") as typeof import("@atlaskit/adf-schema/schema-default");
  const { document } = new JSDOM("").window;
  const parser = DOMParser.fromSchema(defaultSchema);
  return blocks.map((html) => {
    document.body.innerHTML = html;
    return clean(parser.parse(document.body, { preserveWhitespace: true }).toJSON() as AdfNode).content ?? [];
  });
}

/** Drops what only the running editor uses: empty attributes, private ones, and ids that must be unique. */
function clean(node: AdfNode): AdfNode {
  const card = toCard(node);
  if (card) return card;
  const attrs = cleanAttrs(node);
  const marks = node.marks?.map((mark) => ({ type: mark.type, ...(mark.attrs ? { attrs: withoutEmpty(mark.attrs) } : {}) }));
  return {
    type: node.type,
    ...(attrs ? { attrs } : {}),
    ...(node.content ? { content: node.content.map(clean) } : {}),
    ...(marks?.length ? { marks } : {}),
    ...(node.text === undefined ? {} : { text: node.text }),
  };
}

/** Confluence shows a bare web address as a smart link, with the title of the page it leads to. */
function toCard({ type, text, marks = [] }: AdfNode): AdfNode | null {
  const href = marks.length === 1 && marks[0]?.type === "link" ? marks[0].attrs?.["href"] : null;
  return type === "text" && typeof href === "string" && href === text && /^https?:/i.test(href) ? { type: "inlineCard", attrs: { url: href } } : null;
}

const NEEDS_ID = new Set(["taskList", "taskItem", "decisionList", "decisionItem", "status"]);
/** The only attributes Galley ever sets, by block. Everything else is an editor default. */
const KEPT: Record<string, readonly string[]> = {
  heading: ["level"],
  panel: ["panelType"],
  expand: ["title"],
  nestedExpand: ["title"],
  codeBlock: ["language"],
  orderedList: ["order"],
  taskItem: ["state"],
  decisionItem: ["state"],
  status: ["text", "color"],
  date: ["timestamp"],
  table: ["layout", "width"],
  tableHeader: ["colwidth"],
  tableCell: ["colwidth"],
  layoutColumn: ["width"],
  extension: ["layout", "extensionType", "extensionKey", "parameters"],
};

function cleanAttrs({ type, attrs }: AdfNode): Record<string, unknown> | null {
  const kept = withoutEmpty(Object.fromEntries((KEPT[type] ?? []).map((name) => [name, attrs?.[name]])));
  const withId = NEEDS_ID.has(type) ? { ...kept, localId: crypto.randomUUID() } : kept;
  return Object.keys(withId).length ? withId : null;
}

function withoutEmpty(attrs: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(attrs).filter(([name, value]) => value !== null && value !== undefined && !name.startsWith("__")));
}

const ASSET_LINK = "https://galley.invalid/asset/";

export function assetLink(index: number): string {
  return ASSET_LINK + index;
}

function assetIndex(node: AdfNode): number | null {
  const href = node.marks?.find((mark) => mark.type === "link")?.attrs?.["href"];
  return typeof href === "string" && href.startsWith(ASSET_LINK) ? Number(href.slice(ASSET_LINK.length)) : null;
}

/** The numbers of the pictures and diagrams that are waiting to be placed in these blocks. */
export function assetsIn(nodes: AdfNode[]): number[] {
  return nodes.flatMap((node) => [...(assetIndex(node) ?? -1) >= 0 ? [assetIndex(node) as number] : [], ...assetsIn(node.content ?? [])]);
}

export interface PlacedFile {
  fileId: string;
  collection: string;
  alt: string;
  /** On the page, in pixels. Null when the file does not say. */
  size: ImageSize | null;
  isDiagram: boolean;
}

const HOLDS_PICTURES = new Set(["doc", "layoutColumn", "tableCell", "tableHeader", "listItem", "expand", "nestedExpand"]);

/** Swaps each marker for its uploaded picture. A marker with no upload stays as bold text. */
export function placeAssets(doc: AdfDoc, files: ReadonlyMap<number, PlacedFile>): AdfDoc {
  return { ...doc, content: doc.content.map((node) => place(node, "doc", files)) };
}

function place(node: AdfNode, parent: string, files: ReadonlyMap<number, PlacedFile>): AdfNode {
  const only = node.type === "paragraph" && node.content?.length === 1 ? node.content[0] : undefined;
  const file = only ? files.get(assetIndex(only) ?? -1) : undefined;
  if (file && HOLDS_PICTURES.has(parent)) {
    return {
      type: "mediaSingle",
      attrs: pictureLayout(file, parent),
      content: [{ type: "media", attrs: { type: "file", id: file.fileId, collection: file.collection, alt: file.alt, ...file.size } }],
    };
  }
  return node.content ? { ...node, content: node.content.map((child) => placeInline(child, node.type, files)) } : node;
}

/** Without a width Confluence stretches small pictures. A big diagram gets more room than the text, so its labels stay readable. */
function pictureLayout({ size, isDiagram }: PlacedFile, parent: string): Record<string, unknown> {
  if (!size) return { layout: "center" };
  const isWide = isDiagram && parent === "doc" && size.width > PAGE_WIDTH;
  return { layout: isWide ? "wide" : "center", width: Math.min(size.width, isWide ? WIDE_WIDTH : PAGE_WIDTH), widthType: "pixel" };
}

function placeInline(node: AdfNode, parent: string, files: ReadonlyMap<number, PlacedFile>): AdfNode {
  const index = node.type === "text" ? assetIndex(node) : null;
  if (index === null) return place(node, parent, files);
  const file = files.get(index);
  if (file) return { type: "mediaInline", attrs: { type: "image", id: file.fileId, collection: file.collection, alt: file.alt } };
  return { type: "text", text: node.text ?? "", marks: [{ type: "strong" }] };
}
