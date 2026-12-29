import { api, RequestError } from "./api";
import { confluence, samePage, type Connection, type FolderOriginals, type OriginalCopy, type Publication } from "./confluence";
import { preparePictures } from "./images";
import { message } from "./model";
import type { Comparison } from "./PageComparison";
import { sessionFor } from "./proof";

export interface OriginalRow {
  path: string;
  title: string;
  copy?: OriginalCopy;
  person?: string;
  comparison?: Comparison;
  issue?: string;
  reconnect?: string;
  updated?: Publication;
  stopped?: boolean;
}

export interface OriginalPlan {
  rows: OriginalRow[];
  unchanged: number;
}

export interface OriginalProgress {
  phase: "checking" | "comparing" | "updating";
  completed: number;
  total: number;
  title: string;
}

function inFolder(folder: string, path: string) {
  return path.startsWith(folder) && !path.includes("\\") && path.split("/").every((part) => part && part !== "." && part !== "..");
}

function validate(folder: string, { copies, problems }: FolderOriginals) {
  const paths = new Set<string>();
  const pages = new Set<string>();
  for (const { path } of [...copies, ...problems]) {
    if (!inFolder(folder, path) || paths.has(path)) throw new Error("The list of copies does not match this folder. Check again.");
    paths.add(path);
  }
  for (const { hash, source } of copies) {
    const page = source.site + "/" + source.pageId;
    if (!hash || !samePage(source.url, source) || source.isCurrent || source.isReplacing || pages.has(page)) {
      throw new Error("A copy no longer matches its original. Check again.");
    }
    pages.add(page);
  }
}

function requireSaved(root: string, path: string) {
  const local = sessionFor(root, path).snapshot();
  if (local.draft || local.saving || local.conflict) throw new Error("Save your edits in this document first.");
}

function problem(row: OriginalRow, error: unknown): OriginalRow {
  const code = error instanceof RequestError ? error.code : undefined;
  const reconnect = code === "not-connected" || code === "wrong-account" ? row.copy?.source.site : undefined;
  return { ...row, issue: message(error), reconnect };
}

async function reviewCopy(root: string, copy: OriginalCopy, accounts: Map<string, Connection>, signal: AbortSignal) {
  const { path, title, source } = copy;
  const row: OriginalRow = { path, title, copy };
  try {
    requireSaved(root, path);
    const connection = accounts.get(source.site) ?? await confluence.status(undefined, source.site, signal);
    accounts.set(source.site, connection);
    if (!connection.connected || connection.site !== source.site) {
      return { ...row, issue: "Connect to the site you copied this page from.", reconnect: source.site };
    }
    signal.throwIfAborted();
    const comparison = await confluence.compare(path, "update", source, signal);
    if (!samePage(comparison.url, source)) throw new Error("The original page changed. Check this copy individually.");
    const issue = comparison.version !== source.version ? "This page changed in Confluence. Review it individually." : undefined;
    return { ...row, person: connection.personName, comparison, issue };
  } catch (error) {
    signal.throwIfAborted();
    return problem(row, error);
  }
}

/** Nothing in a review writes to disk or Confluence. Only locally changed copies need a live comparison. */
export async function reviewOriginals(
  root: string, folder: string, signal: AbortSignal, progress: (value: OriginalProgress) => void,
): Promise<OriginalPlan> {
  if (!root || !folder.endsWith("/") || folder === "/") throw new Error("Choose a folder in My docs.");
  const plan = await confluence.originals(folder, signal, ({ completed, total, path }) => {
    signal.throwIfAborted();
    if (!inFolder(folder, path)) throw new Error("This copy is outside the selected folder.");
    progress({ phase: "checking", completed, total, title: path.slice(folder.length) });
  });
  signal.throwIfAborted();
  validate(folder, plan);
  const accounts = new Map<string, Connection>();
  const rows: OriginalRow[] = [];
  let unchanged = plan.unchanged;
  for (const [index, copy] of plan.copies.entries()) {
    signal.throwIfAborted();
    progress({ phase: "comparing", completed: index, total: plan.copies.length, title: copy.title });
    const row = await reviewCopy(root, copy, accounts, signal);
    const diff = row.comparison;
    if (!row.issue && diff && !diff.notes.length && diff.before === diff.after && diff.beforeTitle === diff.afterTitle) {
      unchanged++;
    } else rows.push(row);
  }
  for (const { path, reason } of plan.problems) rows.push({ path, title: path.split("/").pop() || path, issue: reason });
  return { rows, unchanged };
}

export const canUpdate = (row: OriginalRow) => !!(row.copy && row.comparison && !row.issue && !row.updated && !row.stopped);

/** Reuse the individual page's reviewed update. Never retry a failed write or accept an overwrite on someone's behalf. */
export async function updateCopy(root: string, row: OriginalRow, signal: AbortSignal): Promise<OriginalRow> {
  const { copy, comparison, path } = row;
  if (!copy || !comparison || !canUpdate(row)) return row;
  try {
    requireSaved(root, path);
    const doc = await api.doc(path);
    if (doc.path !== path || doc.hash !== copy.hash) throw new Error("This file changed since review. Check again.");
    signal.throwIfAborted();
    const { pictures, skipped } = await preparePictures(doc.assets, path);
    if (skipped.length) throw new Error("A picture or diagram could not be prepared. Check this document individually.");
    requireSaved(root, path);
    signal.throwIfAborted();
    const updated = await confluence.updateOriginal(doc, pictures, copy.source.key, comparison.approval);
    return { ...row, updated };
  } catch (error) {
    signal.throwIfAborted();
    return problem(row, error);
  }
}
