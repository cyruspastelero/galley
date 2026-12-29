import type { DocSummary } from "../../src/core/types";
import { array, request, shape, string, type Check } from "./api";
import { nullable, oneOf, pageUrl } from "./confluence";

export type View = "confluence" | "mine";
export const viewNames: Record<View, string> = { confluence: "Confluence", mine: "My docs" };

export interface MirrorChange {
  path: string;
  title: string;
  kind: "new" | "edited" | "moved" | "deleted";
}
export interface MirrorConflict {
  path: string;
  title: string;
  reason: string;
}
/** The folder that copies the reader's personal space. Everything outside it stays on this computer. */
export interface Mirror {
  folder: string;
  site: string;
  spaceName: string;
  spaceUrl: string;
  isSynced: boolean;
  isRunning: boolean;
  lastSyncedAt: string | null;
  error: string | null;
  /** Doc paths in Confluence's order. */
  order: string[];
  /** Folder path to its title in Confluence. */
  folders: Record<string, string>;
  changes: MirrorChange[];
  conflicts: MirrorConflict[];
}

const boolean = (value: unknown): value is boolean => typeof value === "boolean";
const titles: Check<Record<string, string>> = (value): value is Record<string, string> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && Object.values(value).every(string);
const mirror = shape<Mirror>({
  folder: string,
  site: string,
  spaceName: string,
  spaceUrl: pageUrl,
  isSynced: boolean,
  isRunning: boolean,
  lastSyncedAt: nullable(string),
  error: nullable(string),
  order: array(string),
  folders: titles,
  changes: array(shape<MirrorChange>({ path: string, title: string, kind: oneOf("new", "edited", "moved", "deleted") })),
  conflicts: array(shape<MirrorConflict>({ path: string, title: string, reason: string })),
});
const answer = shape({ mirror });
const moved = shape({ path: string });

export const mirrorApi = {
  read: () => request("mirror", shape({ mirror: nullable(mirror) })),
  start: () => request("mirror/start", answer, {}),
  sync: () => request("mirror/sync", answer, {}),
  setSynced: (isSynced: boolean) => request("mirror/synced", answer, { isSynced }),
  /** Moves a doc from My docs into the mirror. Without `under` it goes to the top of the space. */
  add: (path: string, under: string | null) => request("mirror/add", moved, { path, under }),
  copy: (path: string) => request("mirror/copy", moved, { path }),
  resolve: (path: string) => request("mirror/resolve", answer, { path }),
};

export function viewOf(path: string, mirror?: Mirror | null): View {
  return mirror && path.startsWith(mirror.folder + "/") ? "confluence" : "mine";
}

/** Says which view a doc is in, for lists that cover both. */
export function placeOf(path: string, mirror: Mirror | null) {
  if (!mirror) return path;
  const view = viewOf(path, mirror);
  return viewNames[view] + " · " + (view === "confluence" ? path.slice(mirror.folder.length + 1) : path);
}

export function docsIn(view: View, docs: DocSummary[], mirror?: Mirror | null) {
  return docs.filter((doc) => viewOf(doc.path, mirror) === view);
}

/** Docs that Confluence doesn't have yet come after the ones it has. */
export function inOrder(docs: DocSummary[], order: string[]) {
  const ranks = new Map(order.map((path, index) => [path, index]));
  const rank = (doc: DocSummary) => ranks.get(doc.path) ?? order.length;
  return [...docs].sort((a, b) => rank(a) - rank(b));
}

export function firstDoc(view: View, docs: DocSummary[], mirror: Mirror | null) {
  const own = docsIn(view, docs, mirror);
  const sorted = view === "confluence" && mirror ? inOrder(own, mirror.order) : own;
  return (sorted[0] ?? docs[0])?.path ?? "";
}

export function ago(time: string, now: number) {
  const minutes = Math.floor((now - Date.parse(time)) / 60_000);
  if (!(minutes >= 1)) return "just now";
  if (minutes < 60) return minutes + " min ago";
  if (minutes < 24 * 60) return Math.floor(minutes / 60) + " h ago";
  return "on " + new Date(time).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** The folder that holds the pages under this page or folder. */
export function childFolder(path: string) {
  return path.replace(/\/index\.md$/i, "").replace(/\.md$/i, "");
}

const memory = (root: string) => JSON.stringify(["galley-view", root]);

export interface Choice {
  view: View;
  path: string;
}
export function lastChoice(root: string): Choice | undefined {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(memory(root)) ?? "null");
    if (shape<Choice>({ view: oneOf("confluence", "mine"), path: string })(value)) return value;
  } catch {
    /* Without storage the view of the open doc is shown. */
  }
}
export function rememberChoice(root: string, choice: Choice) {
  try {
    localStorage.setItem(memory(root), JSON.stringify(choice));
  } catch {
    /* The view still applies for this session. */
  }
}
