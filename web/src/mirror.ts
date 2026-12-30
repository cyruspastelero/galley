import type { DocSummary } from "../../src/core/types";
import { array, number, request, shape, string, type Check } from "./api";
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
  /** It is about the place of the page, not its text. */
  isMoved: boolean;
  /** Its page was deleted there. The doc is still here. */
  isGone?: boolean;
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
  errorCode: string | null;
  /** Docs in Confluence's order, and folders without docs, which end in a slash. */
  order: string[];
  /** Folder path to its title in Confluence. */
  folders: Record<string, string>;
  folderIds?: Record<string, string>;
  /** Which page each doc is. */
  pageIds: Record<string, string>;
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
  /** Empty when damaged settings do not even name the site. */
  spaceUrl: (value): value is string => value === "" || pageUrl(value),
  isSynced: boolean,
  isRunning: boolean,
  lastSyncedAt: nullable(string),
  error: nullable(string),
  errorCode: nullable(string),
  order: array(string),
  folders: titles,
  folderIds: (value): value is Mirror["folderIds"] => value === undefined || titles(value),
  pageIds: titles,
  changes: array(shape<MirrorChange>({ path: string, title: string, kind: oneOf("new", "edited", "moved", "deleted") })),
  conflicts: array(shape<MirrorConflict>({ path: string, title: string, reason: string, isMoved: boolean, isGone: (value): value is boolean | undefined => value === undefined || boolean(value) })),
});
const answer = shape({ mirror });
const moved = shape({ path: string });

export const mirrorApi = {
  read: () => request("mirror", shape({ mirror: nullable(mirror) })),
  /** `site` is the one the reader chose, when several are connected. */
  start: (site?: string) => request("mirror/start", answer, { site }),
  sync: () => request("mirror/sync", answer, {}),
  setSynced: (isSynced: boolean) => request("mirror/synced", answer, { isSynced }),
  /** Moves a doc from My docs into the mirror. Without `under` it goes to the top of the space. */
  add: (path: string, under: string | null, underId?: string) => request("mirror/add", moved, { path, under, underId }),
  copy: (path: string) => request("mirror/copy", shape({ path: string, leftOut: number }), { path }),
  resolve: (path: string) => request("mirror/resolve", answer, { path }),
  /** Makes a doc whose page was deleted a new one again. Nothing is sent yet. */
  putBack: (path: string) => request("mirror/put-back", answer, { path }),
};

export function viewOf(path: string, mirror?: Mirror | null): View {
  return mirror && path.startsWith(mirror.folder + "/") ? "confluence" : "mine";
}

/** Old and new path of every doc whose page is somewhere else now. */
export function moves(before: Record<string, string>, after: Record<string, string>): [from: string, to: string][] {
  const paths = new Map(Object.entries(after).map(([path, id]) => [id, path]));
  return Object.entries(before).flatMap(([from, id]) => {
    const to = paths.get(id);
    return to && to !== from ? [[from, to] as [string, string]] : [];
  });
}

/** Where a doc goes when it is deleted or replaced. A copy of a space has its own trash. */
export function trashFor(path: string, mirror?: Mirror | null) {
  return (viewOf(path, mirror) === "confluence" ? mirror!.folder + "/" : "") + ".galley/trash";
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
