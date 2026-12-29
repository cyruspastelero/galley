import { join } from "node:path";
import { buildDoc } from "../core/document.js";
import { hashText } from "../core/parse.js";
import { parseSite } from "../confluence/client.js";
import { pageIdIn } from "../confluence/import-body.js";
import { type Links, type PageLink, PageLinks } from "../confluence/links.js";
import { isStarted, isWithin, Mirrors } from "../confluence/mirrors.js";
import { HttpError } from "./http.js";
import { originalInfo } from "./original.js";
import { type DocStore, isDocPath, StoreError } from "./store.js";

const chooseFolder = () => new HttpError(400, "Choose a folder in My docs before looking for changed copies.");
const text = (value: unknown): value is string => typeof value === "string" && !!value.trim();
const invalid = "Check this document’s original page before updating it.";

async function scope(store: DocStore, query: URLSearchParams) {
  const folder = query.get("folder");
  if (!folder?.endsWith("/") || query.getAll("folder").length !== 1 || query.getAll("workspace").length > 1 ||
      [...query.keys()].some((key) => key !== "folder" && key !== "workspace")) throw chooseFolder();
  const path = folder.slice(0, -1);
  if (/^[a-z]:/i.test(path) || /[\\\p{Cc}]/u.test(path) ||
      path.split("/").some((part) => !text(part) || part.startsWith(".") || part === "node_modules")) throw chooseFolder();
  const selected = await store.within(path).catch((error: unknown) => {
    if (error instanceof StoreError || (error instanceof Error && "syscall" in error)) throw chooseFolder();
    throw error;
  });
  const mirrors = Object.entries(await new Mirrors().all()).flatMap(([root, record]) => isStarted(record) ? [join(root, record.folder)] : []);
  if (mirrors.some((mirror) => selected.root === mirror || isWithin(selected.root, mirror))) throw chooseFolder();
  const links = await new PageLinks(store.root, "sources").all();
  // Match the slash too. A sibling page named after the folder belongs to the folder above it.
  const paths = Object.keys(links).filter((file) => file.startsWith(folder) && isDocPath(file) &&
    !mirrors.some((mirror) => isWithin(join(store.root, file), mirror)));
  return { links, mirrors, paths: paths.sort((a, b) => a.localeCompare(b)) };
}

function verified(link: PageLink): boolean {
  const { site, url, source } = link;
  if (!source || !text(source.accountId) || !text(source.title) || typeof source.detached !== "boolean" ||
      !Array.isArray(source.trail) || !source.trail.every(text)) return false;
  if (link.isGuess || !text(link.spaceId) || !text(link.pageId) || !Number.isSafeInteger(link.version) || link.version < 1 ||
      typeof link.hash !== "string" || !text(site) || parseSite(site) !== site || !text(url) || !URL.canParse(url)) return false;
  const page = new URL(url);
  return page.protocol === "https:" && page.host === site && !page.username && !page.password && pageIdIn(url, site) === link.pageId;
}

/** A page may have two local copies, or temporarily two page IDs during replacement. Neither copy can win by order. */
function conflicts(links: Links, paths: string[]) {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  const pending = new Set<string>();
  for (const path of paths) {
    const { site, pageId, replacement } = links[path]!;
    if (!text(site) || !text(pageId)) continue;
    const key = site + "/" + pageId;
    if (seen.has(key)) duplicates.add(key);
    seen.add(key);
    if (!replacement) continue;
    pending.add(key);
    for (const id of [replacement.from, replacement.to]) if (text(id)) pending.add(site + "/" + id);
  }
  return ({ site, pageId }: PageLink) => {
    if (!text(site) || !text(pageId)) return invalid;
    const key = site + "/" + pageId;
    if (pending.has(key)) return "Finish or cancel the replacement for this page first.";
    if (duplicates.has(key)) return "Another copy in this folder points to the same original. Review them separately.";
  };
}

/** No sign-in or network work here. A page still needs its own comparison and confirmation before an update. */
export async function changedOriginals(
  store: DocStore,
  query: URLSearchParams,
  checking: (completed: number, total: number, path: string) => boolean,
) {
  const index = await scope(store, query);
  const conflict = conflicts(index.links, index.paths);
  const copies = [];
  const problems: { path: string; reason: string }[] = [];
  let unchanged = 0;
  // One file at a time keeps a large folder's Markdown and pictures out of memory between rows.
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (const [completed, path] of index.paths.entries()) {
    if (!checking(completed, index.paths.length, path)) return;
    const link = index.links[path]!;
    const reason = conflict(link);
    if (reason || !verified(link)) {
      problems.push({ path, reason: reason ?? invalid });
      continue;
    }
    try {
      if (await store.resolveFile(path) !== join(store.root, path)) {
        problems.push({ path, reason: "This copy points to a different file. Check its location first." });
        continue;
      }
      const markdown = decoder.decode(await store.readFile(path));
      if (link.hasPictures === false && link.hash === hashText(markdown)) {
        unchanged++;
        continue;
      }
      const doc = buildDoc(path, markdown, "");
      const source = await originalInfo(store, doc, index);
      if (!source) problems.push({ path, reason: invalid });
      else if (source.isCurrent) unchanged++;
      else copies.push({ path, title: doc.title, hash: doc.hash, source });
    } catch (error: unknown) {
      const missing = error instanceof StoreError && error.code === "missing";
      problems.push({ path, reason: missing ? "This local copy is missing." : "Galley could not read this copy. Check the file before updating it." });
    }
  }
  return { copies, problems, unchanged };
}
