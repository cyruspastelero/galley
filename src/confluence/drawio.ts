import { posix } from "node:path";
import { looksLikeDrawio, MAX_FILE_BYTES } from "../drawio/file.js";
import { type DocStore, StoreError } from "../server/store.js";
import type { AdfNode } from "./adf.js";
import { type Attachment, type ConfluenceClient, ConfluenceError } from "./client.js";
import { fileName } from "./import.js";
import { PICTURE_TYPES } from "./publish.js";

/** A draw.io diagram on a page, and where its files are here. */
export interface SavedDiagram {
  name: string;
  /** The `.drawio` file. Null when there is none, and `problem` says why. */
  file: string | null;
  /** The picture Confluence shows of it. */
  preview: string | null;
  problem: string;
}
interface DiagramMacro {
  name: string;
  /** The page that holds the file, when the macro says so. */
  pageId: string;
}

const MOST_NESTING = 6;
const DRAWIO = /draw[\s._-]?io|diagrams\.net/i;

/** True for the name of a macro, such as "drawio macro". */
export const isDrawioName = (name: string): boolean => DRAWIO.test(name);

/** Matched loosely: the macro has several forms, and apps may change theirs. */
export function findDrawioMacros(nodes: readonly AdfNode[]): DiagramMacro[] {
  const found = new Map<string, DiagramMacro>();
  const visit = ({ type, attrs = {}, content = [] }: AdfNode): void => {
    if (/extension$/i.test(type)) {
      const settings = settingsIn(attrs["parameters"]);
      if ([attrs["extensionKey"], attrs["extensionType"], settings.get("extensiontitle")].some((name) => typeof name === "string" && isDrawioName(name))) {
        const name = ["diagramname", "diagramdisplayname", "filename", "name"].map((key) => settings.get(key)?.trim()).find(Boolean) ?? "";
        const pageId = /^\d+$/.exec(settings.get("pageid") ?? "")?.[0] ?? "";
        found.set(`${pageId}/${name}`, { name, pageId });
      }
    }
    content.forEach(visit);
  };
  nodes.forEach(visit);
  return [...found.values()];
}

/** Every setting by its name in small letters, however deep it is and whether or not it is wrapped as `{ value }`. */
function settingsIn(parameters: unknown): Map<string, string> {
  const settings = new Map<string, string>();
  const visit = (value: unknown, name: string, depth: number): void => {
    if (typeof value === "string" || typeof value === "number") {
      if (!settings.has(name)) settings.set(name, String(value));
    } else if (typeof value === "object" && value !== null && depth < MOST_NESTING) {
      for (const [key, inner] of Object.entries(value)) visit(inner, key === "value" ? name : key.toLowerCase(), depth + 1);
    }
  };
  visit(parameters, "", 0);
  return settings;
}

/**
 * Saves the source and the picture of every draw.io diagram on a page. Paths are from the docs folder. Never throws for a
 * diagram it cannot get: the text of the page matters more.
 */
export async function saveDiagrams(client: ConfluenceClient, store: DocStore, pageId: string, content: readonly AdfNode[], folder: string): Promise<SavedDiagram[]> {
  const lists = new Map<string, Attachment[]>();
  const attached = async (id: string): Promise<Attachment[]> => {
    const list = lists.get(id) ?? (await client.attachments(id));
    lists.set(id, list);
    return list;
  };
  const saved: SavedDiagram[] = [];
  for (const { name, pageId: owner } of findDrawioMacros(content)) {
    const diagram: SavedDiagram = { name: name || "without a name", file: null, preview: null, problem: "" };
    const attempt = async (work: () => Promise<void>): Promise<void> => {
      try {
        await work();
      } catch (error: unknown) {
        if (!(error instanceof ConfluenceError || error instanceof StoreError)) throw error;
        diagram.problem ||= error.message;
      }
    };
    const save = async (from: string, { id, fileId }: Attachment, extension: string, isWanted: (bytes: Uint8Array) => boolean): Promise<string | null> => {
      const bytes = await client.download(from, id);
      if (!isWanted(bytes)) return null;
      // The file id is in the name, as for pictures, so a new version of a diagram is a new file.
      const path = posix.join(folder, "assets", `${fileName(name)}-${fileName(fileId).slice(0, 8)}${extension}`);
      await store.addFile(path, bytes);
      return path;
    };
    const look = async (from: string): Promise<void> => {
      const files = await attached(from);
      const source = pick(files, sourceNames(name));
      const preview = pick(files, previewNames(name));
      if (source && !diagram.file) {
        diagram.file = await save(from, source, ".drawio", (bytes) => bytes.length <= MAX_FILE_BYTES && looksLikeDrawio(bytes));
        if (!diagram.file) diagram.problem = `"${source.name}" is not a draw.io file that Galley can read.`;
      }
      if (preview && !diagram.preview) diagram.preview = await save(from, preview, posix.extname(preview.name).toLowerCase(), () => true);
    };
    if (!name) diagram.problem = "The macro does not say which file it shows.";
    else {
      for (const from of new Set([owner || pageId, pageId])) if (!diagram.file) await attempt(() => look(from));
      if (diagram.file) diagram.problem = "";
      else diagram.problem ||= "Its source is not attached to the page.";
    }
    saved.push(diagram);
  }
  return saved;
}

const stemOf = (name: string): string => name.replace(/\.(?:drawio|dio|xml)$/i, "").replace(/\.drawio$/i, "");
const sourceNames = (name: string): string[] => [name, ...["", ".drawio", ".xml", ".drawio.xml", ".dio"].map((end) => stemOf(name) + end)];
const previewNames = (name: string): string[] => [name, stemOf(name)].flatMap((base) => Object.keys(PICTURE_TYPES).flatMap((end) => [base + end, `${base}.drawio${end}`]));

/** The exact name first, then one that differs only in letter case. */
function pick(files: readonly Attachment[], names: readonly string[]): Attachment | undefined {
  const fold = (name: string): string => name.normalize("NFC").toLowerCase();
  for (const name of names) {
    const file = files.find((item) => item.name === name) ?? files.find((item) => fold(item.name) === fold(name));
    if (file) return file;
  }
  return undefined;
}
