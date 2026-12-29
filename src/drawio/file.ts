import { inflateRawSync } from "node:zlib";
import { type Element, MarkupError, readXml } from "../core/markup.js";

/** The file is not one Galley can read. The message says why. */
export class DrawioError extends Error {
  readonly code = "unreadable";
}

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** For all pages of a file together, once they are unpacked. A small file can unpack to gigabytes. */
const MAX_UNPACKED_CHARS = 10 * 1024 * 1024;
/** Elements, attributes and texts of all pages. The 20,000 cells that Galley reads have about 15 each. */
const MAX_PARTS = 400_000;

export interface PageSource {
  /** What links between pages call it. */
  id: string;
  name: string;
  /** The `root` element, which lists every cell. Null when the page cannot be read. */
  root: Element | null;
  problem: string;
}
export interface DrawioFile {
  pages: PageSource[];
  /** Words that labels may refer to as `%name%`, for the whole file. */
  vars: Record<string, string>;
}

/** A quick look, to tell a diagram from an error page. */
export function looksLikeDrawio(bytes: Uint8Array): boolean {
  return /<(?:mxfile|mxGraphModel)[\s>]/.test(Buffer.from(bytes.subarray(0, 64 * 1024)).toString("utf8"));
}

/** Unpacks every page. One that is damaged does not stop the others. */
export function openDrawio(bytes: Uint8Array): DrawioFile {
  if (bytes.length > MAX_FILE_BYTES) throw new DrawioError(`It is over ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
  if (!looksLikeDrawio(bytes)) throw new DrawioError("It is not a draw.io file.");
  const parts = { parts: MAX_PARTS };
  const file = parse(decodeText(bytes), parts);
  if (file.tag === "mxGraphModel") return { pages: [{ id: "", name: "Page 1", root: rootOf(file), problem: "" }], vars: {} };
  if (file.tag !== "mxfile") throw new DrawioError(`It is not a draw.io file: it starts with <${file.tag}>.`);
  let budget = MAX_UNPACKED_CHARS;
  const pages = elements(file, "diagram").map((diagram, index): PageSource => {
    const id = diagram.attrs["id"] ?? "";
    const name = diagram.attrs["name"]?.replace(/\s+/g, " ").trim() || `Page ${index + 1}`;
    try {
      const plain = elements(diagram, "mxGraphModel")[0];
      if (plain) return { id, name, root: rootOf(plain), problem: "" };
      const xml = unpack(diagram.children.filter((child) => typeof child === "string").join(""), budget);
      budget -= xml.length;
      return { id, name, root: rootOf(parse(xml, parts)), problem: "" };
    } catch (error: unknown) {
      if (!(error instanceof DrawioError)) throw error;
      return { id, name, root: null, problem: `This page could not be read. ${error.message}` };
    }
  });
  if (pages.length === 0) throw new DrawioError("It has no pages.");
  return { pages, vars: readVars(file.attrs["vars"]) };
}

export function elements(parent: Element, tag: string): Element[] {
  return parent.children.filter((child) => typeof child !== "string").filter((child) => child.tag === tag);
}

function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new DrawioError("It is not saved as UTF-8 text.");
  }
}

function parse(xml: string, budget: { parts: number }): Element {
  // Said by itself, because it is the usual start of an attack and never part of a diagram.
  if (/<!(?:DOCTYPE|ENTITY)/i.test(xml)) throw new DrawioError("It has a document type or entities, which Galley does not read.");
  try {
    return readXml(xml, "XML", budget);
  } catch (error: unknown) {
    if (error instanceof MarkupError) throw new DrawioError(error.message);
    throw error;
  }
}

function rootOf(model: Element): Element {
  const root = model.tag === "mxGraphModel" ? elements(model, "root")[0] : undefined;
  if (!root) throw new DrawioError("It holds no diagram.");
  return root;
}

/** Base64, then raw DEFLATE, then URL-encoding. */
function unpack(text: string, budget: number): string {
  const packed = text.replace(/\s+/g, "");
  if (!packed) throw new DrawioError("It is empty.");
  if (packed.startsWith("%3C")) return decodeUrl(packed);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(packed)) throw new DrawioError("Its content is not packed the way draw.io does it.");
  let unpacked: string;
  try {
    unpacked = inflateRawSync(Buffer.from(packed, "base64"), { maxOutputLength: Math.max(1, budget) }).toString("utf8");
  } catch (error: unknown) {
    const isTooLarge = error instanceof Error && "code" in error && error.code === "ERR_BUFFER_TOO_LARGE";
    throw new DrawioError(isTooLarge ? "It is too large once unpacked." : "Its packed content is damaged.");
  }
  return decodeUrl(unpacked);
}

function decodeUrl(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    if (text.trimStart().startsWith("<")) return text; // Some tools leave this step out, and then a "%" is only a "%".
    throw new DrawioError("Its packed content is damaged.");
  }
}

function readVars(json: string | undefined): Record<string, string> {
  try {
    const data: unknown = JSON.parse(json ?? "{}");
    if (typeof data !== "object" || data === null) return {};
    return Object.fromEntries(Object.entries(data).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch {
    return {}; // Without them a label shows the name of the word, which says more than an error.
  }
}
