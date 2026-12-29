import type { LiveEdit } from "./live.js";
import type { SyncProgress } from "./progress.js";

export interface DocSummary {
  path: string;
  title: string;
  /** ISO timestamp. */
  modifiedAt: string;
  /** From frontmatter `status`, when present. */
  status: string | null;
}

/** One top-level block. `key` changes when its content does, so clients can mark what changed. */
export interface Block {
  key: string;
  /** Destinations supplied by reference definitions elsewhere in the doc. */
  targets?: string[];
  /** Safe to insert as HTML: built from the parsed tree, every string escaped. */
  html: string;
  /** 1-based line in the Markdown file. */
  line: number;
  /** Last line of a source block, inclusive. Generated blocks have no source range. */
  end?: number;
}

export interface Heading {
  level: number;
  text: string;
  slug: string;
}

/** Something that cannot travel inside one paste and is copied on its own. */
export interface Asset {
  /** Matches the marker left in the pasted text, e.g. "[Image 1: …]". */
  index: number;
  kind: "image" | "diagram";
  label: string;
  /** Local URL for images (`/files/…`), or the remote URL. Empty for diagrams. */
  src: string;
  /** Mermaid source for diagrams. Empty for images. */
  code: string;
}

/** Something the reader should know before pasting. */
export interface Note {
  level: "info" | "warning";
  message: string;
  line: number;
}

export interface Doc extends DocSummary {
  markdown: string;
  hash: string;
  blocks: Block[];
  headings: Heading[];
  assets: Asset[];
  notes: Note[];
  words: number;
}

export type CopyTarget = "confluence" | "google" | "markdown";

export interface CopyResult {
  /** For the clipboard's text/html slot. Empty for the markdown target. */
  html: string;
  /** For the clipboard's text/plain slot. */
  text: string;
  /** False when the doc could not be formatted and `html` only holds its source. */
  isFormatted: boolean;
  assets: Asset[];
  notes: Note[];
}

export interface Template {
  id: string;
  name: string;
  description: string;
  /** More than one when it also makes pages under the first. */
  pages: number;
}

export interface SearchResult {
  path: string;
  title: string;
  matches: { line: number; text: string }[];
}

export interface DocEvent {
  /** "history" says that old versions cannot be kept, with the reason in `message`. */
  type: "added" | "changed" | "removed" | "mirror" | "history" | "progress" | "activity";
  /** Empty for "mirror", which says that the copy of the space has a new state, and for "history". */
  path: string;
  message?: string;
  /** Null clears the last progress event, even on failure. */
  progress?: SyncProgress | null;
  /** Current reports in this workspace. An empty list clears the previous snapshot. */
  activity?: LiveEdit[];
}

/** Who changed a doc, only as far as Galley can know. Which agent wrote to the disk is never known. */
export type Writer = "found" | "disk" | "edited" | "galley" | "synced" | "restored";
/** What else happened to it. The text is the one it had then. */
export type Fate = "moved" | "left" | "trashed" | "deleted";

export interface DocVersion {
  id: string;
  /** ISO timestamp. */
  time: string;
  by: Writer | Fate;
  /** The same in words. */
  what: string;
  /** Length of the text. */
  size: number;
}
