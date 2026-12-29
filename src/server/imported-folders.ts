import { join } from "node:path";
import { hashText } from "../core/parse.js";
import type { SyncProgress } from "../core/progress.js";
import { parseSite } from "../confluence/client.js";
import type { ImportedPage } from "../confluence/import.js";
import { pageIdIn } from "../confluence/import-body.js";
import { type ImportedFolder, type PageLink, PageLinks } from "../confluence/links.js";
import { importInto, type Session } from "../confluence/mirror.js";
import { isWithin, mirrorAbove, mirrorsBelow } from "../confluence/mirrors.js";
import { PublishError } from "../confluence/publish.js";
import { openSessionOn } from "../confluence/sessions.js";
import { HttpError, requireString } from "./http.js";
import { originalInfo } from "./original.js";
import { type DocStore, foldCase, isDocPath, StoreError } from "./store.js";

interface SavedFolder {
  view: { id: string; path: string; title: string; site: string; url: string; key: string };
  accountId: string;
  spaceId: string;
  pages: Map<string, PageLink>;
}

type Progress = (value: SyncProgress | null) => void;
type Verified = Map<string, { id: string; version: number }>;
const changed = () => new PublishError("source-changed", "The folder or its Confluence source changed. Open the folder again.");
const text = (value: unknown): value is string => typeof value === "string" && !!value.trim();
const plain = (path: string) => text(path) && !/[\\\0]/.test(path) &&
  path.split("/").every((part) => part && !part.startsWith(".") && part !== "node_modules");

/** A page link in Galley's private records supplies both the account and the remote destination. */
function owner(root: string, link: PageLink): SavedFolder | undefined {
  const { site, spaceId, source, url } = link;
  const folder = source?.folder;
  if (!folder || folder.root !== root || source.reviewOnly !== true || !text(source.accountId)) return;
  if (link.isGuess || !text(spaceId) || !text(link.pageId)) return;
  if (!text(site) || parseSite(site) !== site || !text(url) || !URL.canParse(url)) return;
  const page = new URL(url);
  if (page.protocol !== "https:" || page.host !== site || page.username || page.password || pageIdIn(url, site, true) !== link.pageId) return;
  const { id, path, spaceKey, title } = folder;
  if (!text(id) || !/^\d+$/.test(id) || !text(title) || !plain(path)) return;
  if (!text(spaceKey) || spaceKey === "." || spaceKey === ".." || /[/\\?#\s\p{Cc}\p{Cs}]/u.test(spaceKey)) return;
  const key = hashText(JSON.stringify(["imported-folder", root, path, site, source.accountId, spaceId, id]));
  const address = `https://${site}/wiki/spaces/${encodeURIComponent(spaceKey)}/folder/${id}`;
  return { view: { id, path, title, site, url: address, key }, accountId: source.accountId, spaceId, pages: new Map() };
}

/** A stale record alone cannot restore a removed folder or authorize following a folder link. */
async function present(store: DocStore, folder: SavedFolder) {
  for (const path of folder.pages.keys()) {
    try {
      if (await store.resolveFile(path) === join(store.root, path)) return true;
    } catch (error) {
      if (!(error instanceof StoreError)) throw error;
    }
  }
  return false;
}

async function savedFolders(store: DocStore) {
  const sources = await new PageLinks(store.root, "sources").all();
  const groups = new Map<string, SavedFolder | null>();
  for (const [path, link] of Object.entries(sources)) {
    if (!link.source?.folder || !isDocPath(path)) continue;
    const folder = owner(store.root, link);
    if (!folder || !path.startsWith(folder.view.path + "/")) continue;
    const name = foldCase(folder.view.path);
    const previous = groups.get(name);
    if (previous === null || (previous && previous.view.key !== folder.view.key)) {
      groups.set(name, null);
      continue;
    }
    const group = previous ?? folder;
    group.pages.set(path, link);
    groups.set(name, group);
  }
  if (!groups.size) return [];
  const above = await mirrorAbove(store.root);
  const mirrors = [...(above ? [above] : []), ...await mirrorsBelow(store.root)];
  const available: SavedFolder[] = [];
  for (const group of groups.values()) {
    if (!group) continue;
    const root = join(store.root, group.view.path);
    if (mirrors.some(({ folder }) => root === folder || isWithin(root, folder) || isWithin(folder, root))) continue;
    if (await present(store, group)) available.push(group);
  }
  return available.sort((a, b) => a.view.path.localeCompare(b.view.path));
}

export async function importedFolders(store: DocStore) {
  return (await savedFolders(store)).map(({ view }) => view);
}

/** A skipped page can mean anything from a local edit to lost access. Only a fresh, verified member can be reviewed. */
async function reviewPageId(store: DocStore, item: ImportedPage, folder: SavedFolder, verified: Verified) {
  const live = verified.get(item.path);
  const link = folder.pages.get(item.path);
  if (item.isUnread || !live || !link || link.replacement || link.pageId !== live.id) return;
  if (!Number.isSafeInteger(link.version) || !Number.isSafeInteger(live.version) || live.version < link.version) return;
  try {
    const doc = await store.read(item.path);
    if (link.hash === doc.hash && !link.hasPictures) return;
    const source = await originalInfo(store, doc);
    if (source && !source.isReplacing && !source.isCurrent && source.pageId === live.id &&
        source.site === folder.view.site && source.spaceId === folder.spaceId) return live.id;
  } catch (error) {
    if (error instanceof StoreError) return; // A removed or unreadable local doc cannot be sent.
    throw error;
  }
}

export async function importPages(store: DocStore, session: Session, page: string, report: Progress, saved?: SavedFolder) {
  const verified: Verified = new Map();
  let imported: ImportedFolder | undefined;
  report({ phase: "listing", completed: 0, total: 0, path: "" });
  try {
    const pages = await importInto(store, session, page, {
      folder: "", children: true, onProgress: report,
      ...(saved ? { syncFolder: { id: saved.view.id, path: saved.view.path, spaceId: saved.spaceId } } : {}),
      onFolder: (folder) => { imported = folder; },
      onVerifiedPage: (id, path, version) => { verified.set(path, { id, version }); },
    });
    if (!imported) {
      if (saved) throw changed();
      return { pages };
    }
    const { id, path, title } = imported;
    const folder = (await savedFolders(store)).find(({ view }) => view.path === path && view.id === id);
    if (!folder || folder.view.site !== session.site || folder.accountId !== session.person.accountId ||
        (saved && folder.view.key !== saved.view.key)) throw changed();
    const items: (ImportedPage & { reviewPageId?: string })[] = [];
    for (const item of pages) {
      const review = await reviewPageId(store, item, folder, verified);
      items.push(review ? { ...item, reviewPageId: review } : item);
    }
    return { pages: items, folder: { ...folder.view, title } };
  } finally {
    report(null);
  }
}

export async function folderSession(site: string) {
  // A different account may have connected in another window since the previous import.
  const session = await openSessionOn(site);
  if (!session) throw new PublishError("not-connected", "Connect to the site where you copied this folder.");
  return session;
}

export async function syncImportedFolder(store: DocStore, body: Record<string, unknown>, report: Progress) {
  const path = requireString(body, "path");
  const key = requireString(body, "key");
  if (!plain(path) || !text(key) || Object.keys(body).some((field) => field !== "path" && field !== "key")) {
    throw new HttpError(400, "Choose an imported folder in My docs.");
  }
  const saved = (await savedFolders(store)).find(({ view }) => view.path === path && view.key === key);
  if (!saved) throw changed();
  const session = await folderSession(saved.view.site);
  if (session.person.accountId !== saved.accountId) {
    throw new PublishError("wrong-account", "Connect with the account that imported this folder.");
  }
  return importPages(store, session, saved.view.url, report, saved);
}
