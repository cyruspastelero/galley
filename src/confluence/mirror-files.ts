import { readdir } from "node:fs/promises";
import { basename, extname, join, posix } from "node:path";
import { withoutKept } from "../core/kept.js";
import { hashText } from "../core/parse.js";
import { relink } from "../core/relink.js";
import type { Doc } from "../core/types.js";
import { type DocStore, foldCase, StoreError } from "../server/store.js";
import { fileName } from "./file-name.js";
import { type PageLink, PageLinks } from "./links.js";
import { folderOf } from "./mirror-docs.js";
import { DEFAULT_FOLDER, isWithin, type MirrorRecord, Mirrors } from "./mirrors.js";
import { findStrays, keepStrays } from "./strays.js";
import { moveDoc, moveDocs, plannedMoves } from "./move-doc.js";
import { oneMoveAtATime } from "./moves-lock.js";

/** Find a free document name and a free subtree for its children. */
async function freePath(store: DocStore, folder: string, name: string, reserved: readonly string[] = []): Promise<string> {
  const docs = (await store.list()).map(({ path }) => path).concat(reserved).map(foldCase);
  for (let count = 1; ; count += 1) {
    const base = posix.join(folder, count === 1 ? name : `${name}-${count}`);
    if (!docs.some((path) => path === foldCase(`${base}.md`) || path.startsWith(foldCase(`${base}/`)))) return `${base}.md`;
  }
}

const nameOf = ({ path, title }: Pick<Doc, "path" | "title">): string => (basename(path).toLowerCase() === "index.md" ? fileName(title) : basename(path).replace(/\.md$/i, ""));

/**
 * Moves docs for a person or an agent. Nothing leaves a mirror this way, because its page would look deleted. A doc that
 * enters one becomes a new page, whatever page it had, and takes its pictures along.
 */
export function moveByHand(store: DocStore, links: PageLinks, from: string, to: string): Promise<Doc> {
  return oneMoveAtATime(async () => {
    for (const path of [from, to]) await store.locate(path);
    // Relative addresses in an imported copy can change too. Keep its clean hash when only the addresses changed.
    await moveChecked(store, links, await plannedMoves(store, from, to), (inclusive) => moveDoc(store, inclusive, from, to));
    return store.read(to);
  });
}

/** Moves exactly these docs, from old path to new one, with the same care. */
export function moveTreeByHand(store: DocStore, links: PageLinks, moves: ReadonlyMap<string, string>): Promise<void> {
  return oneMoveAtATime(() => moveChecked(store, links, moves, (inclusive) => moveDocs(store, inclusive, moves)));
}

async function moveChecked(store: DocStore, links: PageLinks, moves: ReadonlyMap<string, string>, move: (inclusive: PageLinks) => Promise<unknown>): Promise<void> {
  const folders = await mirrorFolders();
  const inclusive = new PageLinks(store.root, "inclusive");
  const all = await inclusive.all();
  const mirrorOf = async (path: string): Promise<string | null> => {
    const file = await store.locate(path);
    return folders.find((folder) => isWithin(file, folder)) ?? null;
  };
  const entering: string[] = [];
  for (const [source, target] of moves) {
    if (all[target]?.replacement) throw new StoreError("conflict", "Finish or cancel the replacement at the destination before moving a doc there.");
    const [left, entered] = [await mirrorOf(source), await mirrorOf(target)];
    if (left === entered) continue;
    if (left !== null) throw new StoreError("invalid", `"${source}" is in the copy of your Confluence space, so it cannot be moved out. Copy it instead.`);
    if (all[source]?.replacement) throw new StoreError("conflict", "Finish or cancel the replacement before adding this doc to Confluence.");
    if (await store.isLink(source)) throw new StoreError("invalid", `"${source}" is only a link to another file, so it cannot go to Confluence.`);
    entering.push(target);
  }
  await move(inclusive);
  for (const path of entering) {
    await links.add(path);
    await bringPictures(store, path, (await mirrorOf(path))!);
  }
}

/** While the settings are damaged nothing is sent anyway, and docs can still be moved. */
async function mirrorFolders(): Promise<string[]> {
  const all = await new Mirrors().all().catch(() => ({}));
  return Object.entries(all).map(([root, record]) => join(root, (record as MirrorRecord).folder));
}

/** A page can only use pictures from the mirror, so those from outside are copied in. */
async function bringPictures(store: DocStore, path: string, mirror: string): Promise<void> {
  const doc = await store.read(path);
  const copied = new Map<string, string>();
  for (const { kind, src } of doc.assets) {
    const picture = kind === "image" && src.startsWith("/files/") ? decodeURIComponent(src.slice("/files/".length)) : "";
    if (!picture || copied.has(picture) || isWithin(join(store.root, ...picture.split("/")), mirror)) continue;
    try {
      const content = await store.readFile(picture);
      const extension = extname(picture);
      // Named after what is in it, so it never ends up showing another picture with the same name.
      const target = posix.join(posix.dirname(path), "assets", `${fileName(basename(picture, extension))}-${hashText(content.toString("base64")).slice(0, 8)}${extension}`);
      await store.addFile(target, content);
      copied.set(picture, target);
    } catch (error: unknown) {
      if (!(error instanceof StoreError)) throw error; // A missing picture stays missing, and a push says so.
    }
  }
  const markdown = relink(doc.markdown, path, path, copied);
  if (markdown !== doc.markdown) await store.save(path, markdown, doc.hash);
}

/** From My docs into the mirror, together with the docs under it. The parent is a doc or a folder there, or null for the top. */
export async function addToMirror(store: DocStore, links: PageLinks, record: MirrorRecord, path: string, parent: string | null, reserved: string[]): Promise<string> {
  if (path.startsWith(`${record.folder}/`)) throw new StoreError("invalid", `"${path}" is already in "${record.folder}".`);
  const doc = await store.read(path);
  let folder = record.folder;
  if (parent !== null) {
    if (!parent.startsWith(`${record.folder}/`) || parent.split("/").some((part) => part === "" || part.startsWith("."))) throw new StoreError("invalid", `"${parent}" is not in "${record.folder}".`);
    folder = folderOf(parent);
    if (parent.toLowerCase().endsWith(".md")) await store.read(parent);
  }
  const target = await freePath(store, folder, nameOf(doc), reserved.map((item) => record.folder + "/" + item));
  return (await moveByHand(store, links, path, target)).path;
}

/** A copy keeps the last confirmed page and its original blocks, without becoming another owner of that page. */
export async function copyFromMirror(store: DocStore, links: PageLinks, record: MirrorRecord, path: string): Promise<{ path: string; leftOut: number }> {
  if (!path.startsWith(`${record.folder}/`)) throw new StoreError("invalid", `"${path}" is not in "${record.folder}".`);
  const doc = await store.read(path);
  const all = await new PageLinks(store.root, "inclusive").all();
  const reserved = Object.keys(all).filter((name) => all[name]?.replacement);
  const target = await freePath(store, "", nameOf(doc), reserved);
  const link = all[path];
  const source = link && await store.resolveFile(path) === join(store.root, path) ? copiedSource(link, record) : null;
  const originals = link && source ? await links.originals(link) : null;
  const relocated = relink(doc.markdown, path, target, new Map());
  await links.remove(target);
  if (link && source) {
    const copy = await store.create(target, relocated);
    // Older mirrors may know the exact page but lack its saved blocks. Fetch those only during review.
    await links.set(target, { ...link, hash: link.hash === doc.hash ? copy.hash : link.hash, source }, originals ?? undefined);
    return { path: target, leftOut: 0 };
  }
  const { markdown, count } = withoutKept(relocated);
  return { path: (await store.create(target, markdown)).path, leftOut: count };
}

function copiedSource(link: PageLink, record: MirrorRecord): PageLink["source"] | null {
  if (link.site !== record.site || link.spaceId !== record.spaceId || link.source?.detached || link.isGuess || link.replacement || !link.hash) return null;
  const nodes = new Map(record.nodes.map((node) => [node.id, node]));
  const page = nodes.get(link.pageId);
  if (page?.kind !== "page") return null;
  const trail: string[] = [];
  nodes.delete(page.id);
  for (let parent = nodes.get(page.parentId); parent; parent = nodes.get(parent.parentId)) {
    trail.unshift(parent.title);
    nodes.delete(parent.id);
  }
  return { accountId: record.accountId, title: page.title, trail: [record.spaceName || record.spaceKey, ...trail], detached: true };
}

/** `confluence`, or the next name that is free. A folder with nothing in it but pages of this space is used as it is. */
export async function chooseFolder(store: DocStore, links: PageLinks, space: Pick<MirrorRecord, "site" | "spaceId">): Promise<string> {
  const [docs, all, entries] = [(await store.list()).map(({ path }) => path), await links.all(), await readdir(store.root, { withFileTypes: true })];
  const isOwn = (path: string): boolean => all[path]?.site === space.site && all[path].spaceId === space.spaceId && !all[path].source?.reviewOnly;
  for (let count = 1; ; count += 1) {
    const folder = count === 1 ? DEFAULT_FOLDER : `${DEFAULT_FOLDER}-${count}`;
    // "Confluence" is the same folder on many disks, but its path is not the one that would be remembered.
    const found = entries.find(({ name }) => foldCase(name) === folder);
    const isFree = docs.every((path) => foldCase(path) !== `${folder}.md` && (!foldCase(path).startsWith(`${folder}/`) || (path.startsWith(`${folder}/`) && isOwn(path))));
    if (isFree && (!found || (found.isDirectory() && found.name === folder))) return folder;
  }
}

/** Docs that were moved without Galley keep their pages, when that is certain. */
async function keepSure(store: DocStore, links: PageLinks): Promise<void> {
  const [docs, all] = [await store.listHashed(), await new PageLinks(store.root, "inclusive").all()];
  const present = new Set(docs.map(({ path }) => path));
  const missing = Object.entries(all).filter(([path, link]) => !link.source?.detached && !link.source?.reviewOnly && !present.has(path)).map(([path, link]) => ({ path, link, title: undefined }));
  await keepStrays(links, (await findStrays(store, links, docs.filter(({ path }) => !all[path]), missing)).strays);
}

/** Docs that are pages of the space already move into the mirror, with their edits. So there is never a second copy. */
export async function adoptLinked(store: DocStore, links: PageLinks, { folder, site, spaceId, accountId }: MirrorRecord): Promise<void> {
  await keepSure(store, links);
  const present = new Map((await store.list()).map(({ path }) => [path, path.startsWith(`${folder}/`)]));
  const own = Object.entries(await links.all()).filter(([, link]) => link.site === site && link.spaceId === spaceId);
  for (const [path, link] of own) {
    if (!link.source) continue;
    if (link.replacement) throw new StoreError("conflict", `Finish or cancel the replacement of "${path}" before syncing.`);
    if (present.has(path) && link.source.accountId !== accountId) throw new StoreError("conflict", `"${path}" was imported by another Confluence account. Connect that account first.`);
  }
  // Docs in the mirror come first, so another doc with the same page becomes the plain one.
  own.sort(([a], [b]) => Number(present.get(b) ?? false) - Number(present.get(a) ?? false));
  const pages = new Set<string>();
  const moves = new Map<string, string>();
  const taken = new Set([...present.keys()].map(foldCase));
  for (const [path, link] of own) {
    const { pageId } = link;
    if (link.source?.reviewOnly) {
      // Keep a manually linked draft in My docs. The mirror gets its own copy of the page.
      const source = { ...link.source, detached: true };
      if (!(await links.swap(path, link, { ...link, source }))) throw new StoreError("conflict", "A linked draft changed. Try syncing again.");
      continue;
    }
    // A link without a file, or to a file elsewhere, would plan to delete the page or keep a second doc for it.
    if (!present.has(path) || pages.has(pageId) || (await store.isLink(path))) {
      await links.remove(path);
      continue;
    }
    pages.add(pageId);
    if (present.get(path)) continue;
    const base = `${folder}/${path.replace(/\.md$/i, "")}`;
    const target = taken.has(foldCase(`${base}.md`)) ? `${base}-${pageId}.md` : `${base}.md`;
    taken.add(foldCase(target));
    moves.set(path, target);
  }
  if (moves.size) await moveDocs(store, links, moves);
  const mirror = join(store.root, folder);
  for (const path of moves.values()) await keepUnedited(store, links, path, () => bringPictures(store, path, mirror));
  for (const [path, link] of Object.entries(await links.all())) {
    if (link.source && path.startsWith(folder + "/") && link.site === site && link.spaceId === spaceId) await links.adopt(path, link);
  }
}

/** A picture that got another address is the same picture, so the doc must not start to look edited. */
async function keepUnedited(store: DocStore, links: PageLinks, path: string, change: () => Promise<void>): Promise<void> {
  const link = (await links.all())[path];
  const before = await store.read(path);
  await change();
  const after = await store.read(path);
  if (link && link.hash === before.hash && after.hash !== before.hash) await links.set(path, { ...link, hash: after.hash });
}
