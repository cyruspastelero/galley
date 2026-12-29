import { join, resolve } from "node:path";
import { hashText } from "../core/parse.js";
import type { Doc } from "../core/types.js";
import { type PageLink, PageLinks } from "../confluence/links.js";
import { Mirror, mirrorOf, type Session } from "../confluence/mirror.js";
import { assertReachable, isWithin, mirrorAbove } from "../confluence/mirrors.js";
import { type PageContext, pictureHashes } from "../confluence/page-comparison.js";
import { type OriginalTarget, Publisher, PublishError } from "../confluence/publish.js";
import { openSessionOn } from "../confluence/sessions.js";
import { DocStore } from "./store.js";

export type OriginalContext = PageContext & { target: OriginalTarget };
const changed = () => new PublishError("source-changed", "The document or its source changed. Reopen the document to check the original.");

const readSource = async (store: DocStore, path: string) => (await new PageLinks(store.root, "sources").all())[path];

/** Only Galley's private records can designate a page. A file name, pasted URL or Markdown field never can. */
async function identified(store: DocStore, doc: Doc) {
  const { path } = doc;
  const link = await readSource(store, path);
  const source = link?.source;
  if (!link || !source?.accountId || link.isGuess || !link.spaceId || !link.pageId) return;
  const file = await store.resolveFile(path);
  if (file !== join(store.root, path) || await mirrorOf(file)) return;
  const pageId = link.replacement?.from ?? link.pageId;
  const url = link.replacement?.fromUrl ?? link.url;
  if (!URL.canParse(url)) return;
  const address = new URL(url);
  if (address.protocol !== "https:" || address.host !== link.site || address.username || address.password) return;
  const files = await pictureHashes(store, doc);
  // The id remains stable during replacement, including the interval between handoff and rename.
  const key = hashText(JSON.stringify([file, link.site, link.spaceId, pageId, source.accountId, source.detached, doc.hash, [...files].sort()]));
  return { key, files, link, source, pageId, url };
}

export async function originalInfo(store: DocStore, doc: Doc) {
  const found = await identified(store, doc);
  if (!found) return;
  const { key, link, source, pageId, url, files } = found;
  const targets = link.hasPictures ? (await new PageLinks(store.root).originals(link))?.targets : undefined;
  const changedPicture = [...files].some(([path, hash]) => {
    const target = targets?.[join(store.root, path)];
    return target?.startsWith("picture:") && target !== "picture:" + hash;
  });
  return {
    key, site: link.site, spaceId: link.spaceId, pageId, url, title: source.title, trail: source.trail,
    version: link.replacement?.version ?? link.version, isReplacing: !!link.replacement, isCurrent: link.hash === doc.hash && !changedPicture,
  };
}

export async function openOriginal(store: DocStore, path: string, key: string): Promise<OriginalContext> {
  const verify = async () => {
    const found = await identified(store, await store.read(path));
    if (!found || !key || key !== found.key) throw changed();
    return found;
  };
  const { link, files } = await verify();
  // Another Galley window or the CLI may have changed the account on this site since import.
  const session = await openSessionOn(link.site);
  if (!session) throw new PublishError("not-connected", "Connect to the site where you copied this page.");
  const links = new PageLinks(store.root, "inclusive");
  const target = { path, key, link, files, verify: async () => { await verify(); } };
  const publisher = new Publisher(session.client, session.person, session.site, store, links, target);
  return { session, path, store, links, publisher, target };
}

/** For linked docs, calculate the comparison in the same folder as the eventual write. */
export async function openLinked(store: DocStore, path: string, session: Session): Promise<PageContext> {
  const file = await store.resolveFile(path);
  const found = await mirrorOf(file);
  if (found) {
    assertReachable(store.root, found);
    store = await DocStore.open(found.folder);
    path = file.slice(found.folder.length + 1);
  }
  const links = new PageLinks(store.root);
  const publisher = new Publisher(session.client, session.person, session.site, store, links);
  return { session, path, store, links, publisher };
}

export async function writeOriginal<T>(context: OriginalContext, mirror: Mirror, work: () => Promise<T>): Promise<T> {
  const { path, links, target, session, store } = context;
  const { link } = target;
  const id = link.replacement?.from ?? link.pageId;
  const release = await links.claimPage(link.site, id);
  if (!release) throw new PublishError("busy", "Another window is working on this page. Try again when it finishes.");
  try {
    await target.verify();
    const found = await mirrorAbove(await store.resolveFile(path));
    const sameSpace = found && found.record.site === link.site && found.record.spaceId === link.spaceId;
    const owner = await new PageLinks(store.root).ownerOf(link.site, id, path);
    if (owner && (!sameSpace || !isWithin(resolve(store.root, owner), found.folder))) {
      throw new PublishError("page-taken", "Another local document is linked to this page. Review that copy first.");
    }
    if (await links.hasOtherReplacement(path, link)) throw new PublishError("busy", "Finish the other replacement for this page first.");
    if (!sameSpace) return await work();
    assertReachable(store.root, found);
    const active = found.root === store.root ? mirror : new Mirror(await DocStore.open(found.root));
    return await active.withOriginal(session, link, () => readSource(store, path), work);
  } finally {
    await release();
  }
}
