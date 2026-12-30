import type { ServerResponse } from "node:http";
import { titleFromPath } from "../../src/core/templates";
import type { Doc } from "../../src/core/types";
import type { Mirror, MirrorChange } from "./mirror";
import { rememberSource } from "./mockOriginal";

export interface Desk {
  files: Map<string, Doc>;
  write: (path: string, markdown: string) => Doc;
  remove: (path: string) => void;
  changed: () => void;
}

const FOLDER = "confluence";
const site = "example.atlassian.net";
const top = FOLDER + "/Overview";
const pages: [path: string, title: string, text: string][] = [
  [top + ".md", "Overview", "Notes and plans I keep for myself."],
  [top + "/Weekly notes.md", "Weekly notes", "One page for each week."],
  [top + "/Weekly notes/Week 52.md", "Week 52", "Finished the retry work."],
  [top + "/Weekly notes/Week 51.md", "Week 51", "Reviewed the ledger export."],
  [top + "/Projects/Payment retries.md", "Payment retries", "We retry a failed payment three times."],
  [top + "/Projects/Ledger export.md", "Ledger export", "Finance downloads the ledger every Monday."],
  [top + "/Reading list.md", "Reading list", "Articles to read next."],
];

let mirror: Omit<Mirror, "changes" | "pageIds"> | null = null;
/** Page id by path. */
const ids = new Map<string, string>();
/** What each page said at the last sync. */
const synced = new Map<string, string>();

function changes(files: Map<string, Doc>): MirrorChange[] {
  const conflicts = new Set(mirror?.conflicts.map(({ path }) => path));
  const here = [...files.values()].filter(({ path }) => path.startsWith(FOLDER + "/") && !conflicts.has(path));
  return [
    ...here
      .filter(({ path, hash }) => synced.get(path) !== hash)
      .map(({ path, title }) => ({ path, title, kind: synced.has(path) ? ("edited" as const) : ("new" as const) })),
    ...[...synced.keys()]
      .filter((path) => !files.has(path))
      .map((path) => ({ path, title: titleFromPath(path), kind: "deleted" as const })),
  ];
}

const current = ({ files }: Desk) => ({ mirror: mirror && { ...mirror, changes: changes(files), pageIds: Object.fromEntries(ids) } });

function start({ write }: Desk) {
  for (const [index, [path, title, text]] of pages.entries()) {
    synced.set(path, write(path, `# ${title}\n\n${text}\n`).hash);
    ids.set(path, String(500 + index));
  }
  mirror = {
    folder: FOLDER,
    site,
    spaceName: "Alex Morgan",
    spaceUrl: `https://${site}/wiki/spaces/~alex`,
    isSynced: true,
    isRunning: false,
    lastSyncedAt: new Date().toISOString(),
    error: null,
    errorCode: null,
    order: pages.map(([path]) => path),
    folders: { [top + "/Projects"]: "Projects 2026", [top + "/Archive"]: "Old plans" },
    folderIds: { [top + "/Projects"]: "600", [top + "/Archive"]: "601" },
    conflicts: [],
  };
}

/** What the reader would find on arrival. Tests and screenshots ask for one by name. */
export type Scene = "none" | "synced" | "changed" | "unsynced" | "syncing" | "conflict" | "error" | "refused" | "missing" | "damaged" | "moved" | "gone";
export function setScene(scene: Scene, desk: Desk) {
  for (const path of [...desk.files.keys()]) if (path.startsWith(FOLDER + "/")) desk.remove(path);
  synced.clear();
  ids.clear();
  mirror = null;
  if (scene !== "none") {
    start(desk);
    mirror = { ...mirror!, lastSyncedAt: new Date(Date.now() - 2.5 * 60_000).toISOString() };
    if (scene !== "synced" && scene !== "syncing") {
      desk.write(top + "/Reading list.md", "# Reading list\n\nArticles and books to read next.\n");
      desk.write(top + "/Projects/Refunds.md", "# Refunds\n\nA first draft.\n");
    }
    if (scene === "conflict") {
      const path = top + "/Weekly notes/Week 52.md";
      desk.write(path, "# Week 52\n\nFinished the retry work, and wrote it up.\n");
      mirror.conflicts = [{ path, title: "Week 52", reason: "Edited here and in Confluence.", isMoved: false }];
    }
    if (scene === "gone") {
      const [path, reason] = [top + "/Weekly notes/Week 52.md", "Its page was deleted in Confluence."];
      mirror.conflicts = [{ path, title: "Week 52", reason, isMoved: false, isGone: true }];
    }
    if (scene === "moved") {
      const [path, reason] = [top + "/Weekly notes/Week 52.md", "It was moved both here and in Confluence."];
      mirror.conflicts = [{ path, title: "Week 52", reason, isMoved: true }];
    }
    if (scene === "unsynced") mirror.isSynced = false;
    if (scene === "syncing") mirror.isRunning = true;
    if (scene === "error") mirror.error = "Could not reach example.atlassian.net. Check your connection.";
    if (scene === "refused") Object.assign(mirror, { error: "Confluence did not accept the token.", errorCode: "not-connected" });
    if (scene === "missing") Object.assign(mirror, { error: 'The folder "confluence" is missing.', errorCode: "missing" });
    if (scene === "damaged") Object.assign(mirror, { error: "Galley cannot read mirrors.json.", errorCode: "damaged", isSynced: false, site: "", spaceUrl: "" });
  }
  desk.changed();
}

/** Somebody edits a page in Confluence, and the edit comes in. */
export const editThere = (path: string, markdown: string, desk: Desk) => synced.set(path, desk.write(path, markdown).hash);

/** A page moves in Confluence and its doc follows, or without `to` the page is deleted and its doc goes to the trash. */
export function moveThere(path: string, to: string | null, desk: Desk) {
  const [file, id] = [desk.files.get(path)!, ids.get(path)!];
  mirror!.isRunning = true;
  desk.remove(path);
  ids.delete(path);
  synced.delete(path);
  mirror!.order = mirror!.order.flatMap((item) => (item !== path ? [item] : to ? [to] : []));
  if (to) {
    synced.set(to, desk.write(to, file.markdown).hash);
    ids.set(to, id);
  }
  mirror!.isRunning = false;
  desk.changed();
}

export const isMirrored = (path: string) => mirror !== null && path.startsWith(FOLDER + "/");
export const hasMirror = () => mirror !== null;

export function mirrorPage(path: string, files: Map<string, Doc>) {
  const index = mirror?.order.indexOf(path) ?? -1;
  const page = { url: `https://${site}/wiki/pages/${500 + index}`, isCurrent: synced.get(path) === files.get(path)?.hash };
  return { page: index >= 0 ? page : null, suggestedParent: null };
}

export function mirrorPlan(files: Map<string, Doc>, folder?: string | null) {
  const actions = { new: "create", edited: "update", moved: "move", deleted: "delete" } as const;
  const selected = changes(files).filter(({ path }) => !folder || path === folder + ".md" || path.startsWith(folder + "/"));
  const steps = selected.map(({ path, title, kind }) => ({
    action: actions[kind],
    path,
    title,
    url: mirrorPage(path, files).page?.url ?? "",
    detail: "",
    notes: [],
  }));
  return { approval: "mirror-" + (folder ?? "") + steps.map(({ path }) => path).join(), steps };
}

export function mirrorPush(approval: unknown, desk: Desk, response: ServerResponse, folder?: string | null) {
  const plan = mirrorPlan(desk.files, folder);
  if (approval !== plan.approval) {
    response.statusCode = 409;
    return { code: "plan-changed", error: "Something changed. Check the changes again." };
  }
  for (const { path } of plan.steps) {
    const file = desk.files.get(path);
    if (!file) {
      synced.delete(path);
      continue;
    }
    synced.set(path, file.hash);
    if (!mirror!.order.includes(path)) mirror!.order.push(path);
    if (!ids.has(path)) ids.set(path, String(500 + mirror!.order.indexOf(path)));
  }
  desk.changed();
  return { done: plan.steps, failed: null };
}

export function mockMirror(
  action: string,
  data: Record<string, unknown>,
  connected: boolean,
  desk: Desk,
  response: ServerResponse,
) {
  const refuse = (status: number, code: string, error: string) => {
    response.statusCode = status;
    return { code, error };
  };
  if (action === "mirror") return current(desk);
  const file = desk.files.get(String(data.path));
  const needsNetwork = action !== "mirror/add" && action !== "mirror/copy" && data.isSynced !== false;
  if (needsNetwork && !connected) return refuse(409, "not-connected", "Connect to Confluence first.");
  if (action === "mirror/start") start(desk);
  if (!mirror) return refuse(409, "no-mirror", "Copy your personal space here first.");
  if (action === "mirror/synced") mirror.isSynced = data.isSynced === true;
  if (action === "mirror/sync" && mirror.errorCode === "missing") {
    response.statusCode = 404;
    return { error: mirror.error };
  }
  if (needsNetwork && !mirror.isSynced) return refuse(409, "unsynced", "Turn syncing on first.");
  if (needsNetwork) {
    mirror.lastSyncedAt = new Date().toISOString();
    mirror.error = null;
    mirror.errorCode = null;
  }
  if (action === "mirror/bulk" || action === "mirror/bulk/plan") {
    const { folder } = data;
    if (folder !== null && (typeof folder !== "string" || !isMirrored(folder))) return refuse(400, "invalid", "Choose a folder in your personal space.");
    if (action === "mirror/bulk") return mirrorPush(data.approval, desk, response, folder);
    return { ...mirrorPlan(desk.files, folder), site, leftOut: [] };
  }
  if (action === "mirror/copy" || action === "mirror/add") {
    if (!file) return;
    const name = file.path.split("/").pop()!;
    const under = typeof data.under === "string" ? data.under.replace(/\.md$/, "") : FOLDER;
    const path = action === "mirror/add" ? under + "/" + name : name;
    if (desk.files.has(path)) return refuse(409, "exists", `"${path}" already exists. Choose another name.`);
    const copy = desk.write(path, file.markdown);
    const pageId = ids.get(file.path);
    if (action === "mirror/copy" && pageId) {
      const trail = file.path.split("/").slice(1, -1);
      rememberSource(copy, { site, spaceId: "personal", pageId, url: `https://${site}/wiki/pages/${pageId}`, trail: [mirror.spaceName, ...trail] });
    }
    if (action === "mirror/add") desk.remove(file.path);
    desk.changed();
    return action === "mirror/add" ? { path } : { path, leftOut: file.markdown.split("{kept:").length - 1 };
  }
  if (file && (action === "mirror/resolve" || action === "mirror/put-back")) {
    const conflict = mirror.conflicts.find(({ path }) => path === file.path);
    mirror.conflicts = mirror.conflicts.filter((other) => other !== conflict);
    if (conflict?.isGone) {
      synced.delete(file.path);
      ids.delete(file.path);
      mirror.order = mirror.order.filter((path) => path !== file.path);
      if (action === "mirror/resolve") desk.remove(file.path);
      desk.changed();
      return current(desk);
    }
    synced.set(file.path, desk.write(file.path, `# ${file.title}\n\nThe text from Confluence.\n`).hash);
  }
  desk.changed();
  return current(desk);
}
