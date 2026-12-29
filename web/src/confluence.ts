import type { Doc, Note } from "../../src/core/types";
import { array, extras, number, request, shape, string, type Check } from "./api";
import type { Comparison } from "./PageComparison";

export type Connection =
  /** `needsSite`: several are connected and nothing says which. `wanted`: the doc belongs to a site that is not connected. */
  | { connected: false; needsSite?: boolean; wanted?: string; sites: string[] }
  | { connected: true; site: string; personName: string; sites: string[] };
export interface Sites {
  sites: string[];
  /** The one the docs belong to, or the only one. Null when nothing says which. */
  site: string | null;
  /** True when no other site can be chosen. */
  isFixed: boolean;
}
export interface OriginalLocation {
  site: string;
  spaceId: string;
  pageId: string;
  title: string;
  url: string;
  trail: string[];
  version: number;
}
export interface OriginalPreview extends OriginalLocation {
  approval: string;
}
/** The page a local copy came from. Never a suggested destination for creating a page. */
export interface OriginalPage extends OriginalLocation {
  isCurrent: boolean;
  key: string;
  isReplacing: boolean;
}
export interface OriginalCopy {
  path: string;
  title: string;
  hash: string;
  source: OriginalPage;
}
export interface FolderOriginals {
  copies: OriginalCopy[];
  problems: { path: string; reason: string }[];
  unchanged: number;
}
export interface PageInfo {
  page: { url: string; isCurrent: boolean } | null;
  suggestedParent: { path: string; pageId: string; spaceId: string; site: string } | null;
  source?: OriginalPage | null;
}

export interface Destination {
  site: string;
  spaceId: string;
  parentId: string;
}

export interface Publication {
  url: string;
  title: string;
  created: boolean;
  isAuthor: boolean;
  personName: string;
  notes: Note[];
}

export interface PushStep {
  action: "create" | "update" | "move" | "delete" | "blocked";
  path: string;
  title: string;
  url: string;
  detail: string;
  notes: string[];
  reviewPageId?: string;
}
export interface PushPlan {
  approval: string;
  /** The only site the plan is for. */
  site: string;
  steps: PushStep[];
  /** Docs that belong to another site, so this plan does nothing to them. */
  leftOut: LeftOut[];
}
export interface LeftOut {
  path: string;
  title: string;
  site: string;
}
export interface PushResult {
  done: PushStep[];
  failed: (PushStep & { reason: string }) | null;
}
export interface ImportedPage {
  path: string;
  title: string;
  result: "created" | "updated" | "unchanged" | "skipped";
  reason: string;
  lost: string[];
  reviewPageId?: string;
}
export interface ImportedFolder {
  id: string;
  site: string;
  url: string;
  title: string;
  path: string;
  key: string;
}
export interface ImportResult {
  pages: ImportedPage[];
  folder?: ImportedFolder;
}

const boolean = (value: unknown): value is boolean => typeof value === "boolean";
const connected = shape({ connected: boolean, site: string, personName: string });
const connection: Check<Connection> = (value): value is Connection =>
  shape({ connected: boolean, sites: array(string) })(value) && (!value.connected || connected(value));

const changes = new EventTarget();
/** Calls back after a site was connected or disconnected here. Returns how to stop. */
export function onSitesChanged(run: () => void) {
  changes.addEventListener("change", run);
  return () => changes.removeEventListener("change", run);
}
function changed<T>(result: T) {
  changes.dispatchEvent(new Event("change"));
  return result;
}

export function nullable<T>(check: Check<T>): Check<T | null> {
  return (value): value is T | null => value === null || check(value);
}

export function pageUrl(value: unknown): value is string {
  if (!string(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && url.hostname.endsWith(".atlassian.net") && !url.username && !url.password;
}

const originalLocation = {
  site: string,
  spaceId: string,
  pageId: string,
  title: string,
  url: pageUrl,
  trail: array(string),
  version: number,
};
const original = shape<OriginalPage>({
  ...originalLocation,
  isCurrent: boolean,
  key: (value): value is string => string(value) && value.length > 0,
  isReplacing: boolean,
});
const originals = shape<FolderOriginals>({
  copies: array(shape<OriginalCopy>({ path: string, title: string, hash: string, source: original })),
  problems: array(shape({ path: string, reason: string })),
  unchanged: (value): value is number => number(value) && Number.isSafeInteger(value) && value >= 0,
});

interface CopyProgress {
  completed: number;
  total: number;
  path: string;
}
const copyProgress = shape<CopyProgress>({ completed: number, total: number, path: string });

/** A local scan ends with exactly one complete plan. Never compare a partial list of copies. */
async function readOriginals(response: Response, report: (progress: CopyProgress) => void) {
  const interrupted = new Error("Galley couldn’t finish checking local copies. Check again.");
  const reader = response.body?.pipeThrough(new TextDecoderStream("utf-8", { fatal: true })).getReader();
  if (!reader) throw interrupted;
  let pending = "";
  let previous: CopyProgress | undefined;
  let result: FolderOriginals | undefined;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const lines = value.split("\n");
      lines[0] = pending + lines[0];
      pending = lines.pop()!;
      for (const line of lines) {
        if (result) throw interrupted;
        const item: unknown = JSON.parse(line);
        if (originals(item)) {
          if (previous && item.copies.length + item.problems.length + item.unchanged !== previous.total) throw interrupted;
          result = item;
          continue;
        }
        if (!copyProgress(item) || !Number.isSafeInteger(item.total) || !Number.isSafeInteger(item.completed) ||
            item.completed < 0 || item.completed >= item.total ||
            (previous && (previous.total !== item.total || previous.completed >= item.completed))) throw interrupted;
        previous = item;
        report(item);
      }
    }
    if (pending || !result) throw interrupted;
    return result;
  } catch (error) {
    if (error !== interrupted) throw new Error(interrupted.message, { cause: error });
    throw interrupted;
  } finally {
    reader.releaseLock();
  }
}

const preview = shape<OriginalPreview>({
  ...originalLocation,
  pageId: (value): value is string => string(value) && /^\d+$/.test(value),
  spaceId: (value): value is string => string(value) && value.length > 0,
  version: (value): value is number => number(value) && Number.isSafeInteger(value) && value > 0,
  approval: (value): value is string => string(value) && value.length > 0,
});
export type PageTarget = Pick<OriginalPreview, "site" | "pageId">;

/** A page may have a new title or a canonical URL. Its site and ID must agree. */
export function samePage(address: string, page: PageTarget) {
  const url = new URL(address);
  const id = url.pathname.endsWith("/pages/viewpage.action")
    ? url.searchParams.get("pageId")
    : /\/pages\/(\d+)(?:\/|$)/.exec(url.pathname)?.[1];
  return url.host === page.site && id === page.pageId;
}
const pageInfo = shape<PageInfo>({
  page: nullable(shape({ url: pageUrl, isCurrent: boolean })),
  suggestedParent: nullable(shape({ path: string, pageId: string, spaceId: string, site: string })),
  source: (value): value is PageInfo["source"] =>
    value === undefined || value === null || (original(value) && new URL(value.url).host === value.site),
});

export function oneOf<T extends string>(...values: T[]): Check<T> {
  return (value): value is T => values.some((item) => item === value);
}
const noUrl = (value: unknown): value is string => value === "";
const stepFields = {
  action: oneOf("create", "update", "move", "delete", "blocked"),
  path: string,
  title: string,
  url: (value: unknown): value is string => noUrl(value) || pageUrl(value),
  detail: string,
  notes: array(string),
  reviewPageId: (value: unknown): value is string | undefined => value === undefined || (string(value) && /^\d+$/.test(value)),
};
const steps = array(shape<PushStep>(stepFields));
const pushPlan = shape<PushPlan>({ approval: string, site: string, steps, leftOut: array(shape<LeftOut>({ path: string, title: string, site: string })) });
const pushResult = shape<PushResult>({ done: steps, failed: nullable(shape<PushStep & { reason: string }>({ ...stepFields, reason: string })) });
const importedPage = shape<ImportedPage>({
  path: string,
  title: string,
  result: oneOf("created", "updated", "unchanged", "skipped"),
  reason: string,
  lost: array(string),
  reviewPageId: stepFields.reviewPageId,
});
const relativePath = (path: string) => !/[\\\0]/.test(path) && path.split("/").every((part) => part && !part.startsWith("."));
const folderFields = shape<ImportedFolder>({
  id: string, site: string, url: pageUrl, title: string, path: string, key: string,
});
function importedFolder(value: unknown): value is ImportedFolder {
  if (!folderFields(value) || !relativePath(value.path) || !value.key || !/^\d+$/.test(value.id)) return false;
  const url = new URL(value.url);
  return url.host === value.site && !url.port && url.pathname.endsWith("/folder/" + value.id);
}
const importFields = shape<ImportResult>({
  pages: array(importedPage),
  folder: (v): v is ImportedFolder | undefined => v === undefined || importedFolder(v),
});
function imported(result: unknown): result is ImportResult {
  if (!importFields(result)) return false;
  const folder = result.folder;
  if (!folder) return result.pages.every((page) => !page.reviewPageId);
  return result.pages.every(({ path }) => relativePath(path) && path.startsWith(folder.path + "/"));
}

const publication = shape<Publication>({
  url: pageUrl,
  title: string,
  created: boolean,
  isAuthor: boolean,
  personName: string,
  notes: extras.notes,
});
const comparison = shape<Comparison>({
  before: string, after: string, beforeTitle: string, afterTitle: string,
  version: (value): value is number => number(value) && Number.isSafeInteger(value) && value > 0,
  url: pageUrl, notes: array(string),
  approval: (value): value is string => string(value) && value.length > 0,
});

function query(values: Record<string, string | undefined>) {
  const text = new URLSearchParams(Object.entries(values).filter((entry): entry is [string, string] => !!entry[1])).toString();
  return text && "?" + text;
}

export const confluence = {
  page: (path: string) => request("confluence/page?path=" + encodeURIComponent(path), pageInfo),
  originals: (folder: string, signal: AbortSignal, report: (progress: CopyProgress) => void) =>
    request("confluence/originals" + query({ folder }), originals, undefined, "GET", signal, (response) => readOriginals(response, report)),
  linkOriginal: ({ path, hash }: Pick<Doc, "path" | "hash">, url: string, approval?: string) =>
    request(
      "confluence/original/link",
      (value): value is OriginalPreview => preview(value) && samePage(url, value) && samePage(value.url, value),
      { path, baseHash: hash, url, approval },
    ),
  /** The account for this doc, or without one for the open folder. `site` is the one the reader chose. */
  status: (path?: string, site?: string, signal?: AbortSignal) =>
    request("confluence" + query({ path, site }), connection, undefined, "GET", signal),
  /** Asks nothing of Confluence. */
  sites: () => request("confluence/sites", shape<Sites>({ sites: array(string), site: nullable(string), isFixed: boolean })),
  connect: (site: string, email: string, token: string) =>
    request("confluence/connect", connection, { site, email, token }).then(changed),
  /** Without a site, the server only does it when there is just one. */
  disconnect: (site?: string) => request("confluence/disconnect", shape({ connected: boolean }), site ? { site } : {}).then(changed),
  spaces: (site?: string) =>
    request("confluence/spaces" + query({ site }), shape({ spaces: array(shape({ id: string, key: string, name: string })) })),
  pages: (spaceId: string, site: string) =>
    request(
      "confluence/pages?" + new URLSearchParams({ space: spaceId, site }),
      shape({ pages: array(shape({ id: string, title: string })) }),
    ),
  /** Null copies the connected person's own space. */
  import: (page: string | null, site?: string) => request("confluence/import", imported, { page, site }),
  importedFolders: () => request("confluence/imported-folders", shape({ folders: array(importedFolder) })),
  syncFolder: ({ path, key, id, site }: ImportedFolder) => request(
    "confluence/imported-folders/sync",
    (value): value is ImportResult => imported(value) && value.folder?.key === key && value.folder.path === path &&
      value.folder.id === id && value.folder.site === site,
    { path, key },
  ),
  pushPlan: (spaceId: string, site?: string) =>
    request("confluence/push" + query({ space: spaceId, site }), pushPlan),
  bulkPlan: (folder: string | null) => request("mirror/bulk/plan", pushPlan, { folder }),
  bulkSync: (folder: string | null, approval: string, pictures: Record<string, Record<number, string>>) =>
    request("mirror/bulk", pushResult, { folder, approval, pictures }),
  /** `approval` is the plan on screen. The server refuses to do anything else. */
  push: ({ approval, site }: PushPlan, pictures: Record<string, Record<number, string>>, spaceId: string) =>
    request("confluence/push", pushResult, { approval, pictures, spaceId, site }),
  compare: (path: string, mode: "update" | "replace", source: OriginalPage | undefined, signal: AbortSignal) =>
    request("confluence/compare" + query({ path, mode, sourceKey: source?.key }), comparison, undefined, "GET", signal),
  updateOriginal: ({ path, hash }: Pick<Doc, "path" | "hash">, pictures: Record<number, string>, sourceKey: string, comparison: string, overwrite?: string) =>
    request("confluence/original", publication, { path, baseHash: hash, pictures, sourceKey, comparison, ...(overwrite ? { overwrite } : {}) }),
  /** `baseHash` is the version on screen, and `site` the one shown. The server refuses to publish anything else, or elsewhere. */
  publish: (
    { path, hash }: Pick<Doc, "path" | "hash">,
    pictures: Record<number, string>,
    destination: Pick<Destination, "site"> & Partial<Destination>,
    overwrite?: string,
    comparison?: string,
  ) =>
    request("confluence/publish", publication, {
      path,
      baseHash: hash,
      pictures,
      ...destination,
      ...(comparison ? { comparison } : {}),
      ...(overwrite ? { overwrite } : {}),
    }),
};
