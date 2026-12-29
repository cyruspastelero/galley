import { join, resolve } from "node:path";
import { hashText } from "../core/parse.js";
import type { Doc } from "../core/types.js";
import { ConfluenceError } from "../confluence/client.js";
import { ImportError, parsePageLink } from "../confluence/import.js";
import { originalsForLink } from "../confluence/import-body.js";
import { ImportSources } from "../confluence/import-source.js";
import { type Links, type PageLink, PageLinks } from "../confluence/links.js";
import { Mirror, mirrorOf, type Session } from "../confluence/mirror.js";
import { assertAccount, assertReachable, type FoundMirror, isWithin, mirrorAbove } from "../confluence/mirrors.js";
import { type PageContext, pictureHashes } from "../confluence/page-comparison.js";
import { type OriginalTarget, Publisher, PublishError } from "../confluence/publish.js";
import { openSessionOn, siteOfAddress } from "../confluence/sessions.js";
import { DocStore } from "./store.js";

export type OriginalContext = PageContext & { target: OriginalTarget };
const changed = () => new PublishError("source-changed", "The document or its source changed. Reopen the document to check the original.");

const readSource = async (store: DocStore, path: string) => (await new PageLinks(store.root, "sources").all())[path];

/** Discovery can read the private records once. Every comparison and write reads them again. */
interface SourceIndex {
  links: Links;
  mirrors: readonly string[];
}

/** Only Galley's private records can designate a page. A file name, pasted URL or Markdown field never can. */
async function identified(store: DocStore, doc: Doc, index?: SourceIndex) {
  const { path } = doc;
  const link = index ? index.links[path] : await readSource(store, path);
  const source = link?.source;
  if (!link || !source?.accountId || link.isGuess || !link.spaceId || !link.pageId) return;
  const file = await store.resolveFile(path);
  if (file !== join(store.root, path)) return;
  if (index ? index.mirrors.some((folder) => isWithin(file, folder)) : await mirrorOf(file)) return;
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

export async function originalInfo(store: DocStore, doc: Doc, index?: SourceIndex) {
  const found = await identified(store, doc, index);
  if (!found) return;
  const { key, link, source, pageId, url, files } = found;
  const targets = link.hasPictures ? (await new PageLinks(store.root).originals(link))?.targets : undefined;
  if (index && link.hasPictures && !targets) return;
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

/** A mirror of this exact personal space can own the page. A separate ordinary document cannot. */
async function originalMirror(store: DocStore, path: string, link: PageLink, found: FoundMirror | null) {
  const id = link.replacement?.from ?? link.pageId;
  const sameSpace = found && found.record.site === link.site && found.record.spaceId === link.spaceId;
  const links = new PageLinks(store.root);
  const owner = await links.ownerOf(link.site, id, path);
  if (owner && (!sameSpace || !isWithin(resolve(store.root, owner), found.folder))) {
    throw new PublishError("page-taken", "Another local document is linked to this page. Review that copy first.");
  }
  if (await links.hasOtherReplacement(path, link)) throw new PublishError("busy", "Finish the other replacement for this page first.");
  if (!sameSpace) return null;
  assertReachable(store.root, found);
  return found;
}

export async function writeOriginal<T>(context: OriginalContext, mirror: Mirror, work: () => Promise<T>): Promise<T> {
  const { path, links, target, session, store } = context;
  const { link } = target;
  const id = link.replacement?.from ?? link.pageId;
  const release = await links.claimPage(link.site, id);
  if (!release) throw new PublishError("busy", "Another window is working on this page. Try again when it finishes.");
  try {
    await target.verify();
    const found = await originalMirror(store, path, link, await mirrorAbove(await store.resolveFile(path)));
    if (!found) return await work();
    const active = found.root === store.root ? mirror : new Mirror(await DocStore.open(found.root));
    return await active.withOriginal(session, link, () => readSource(store, path), work);
  } finally {
    await release();
  }
}

interface LinkRequest {
  path: string;
  baseHash: string;
  url: string;
  approval?: string;
}

/** An attachment needs a full page address. Never visit the supplied URL or store its tracking parameters. */
function exactAddress(input: string) {
  const site = siteOfAddress(input);
  const invalid = () => new ImportError("Paste the full HTTPS address of one Confluence page.");
  if (!site) throw invalid();
  const url = new URL(input);
  if (url.host !== site || url.username || url.password || !url.pathname.includes("/pages/")) throw invalid();
  const byQuery = /^\/(?:wiki\/)?pages\/viewpage\.action$/.test(url.pathname);
  if (url.searchParams.getAll("pageId").length !== (byQuery ? 1 : 0)) throw invalid();
  if (url.searchParams.has("preview") || url.searchParams.has("pageVersion")) throw invalid();
  const target = parsePageLink(input, site);
  if (!("pageId" in target)) throw invalid();
  return { site, pageId: target.pageId };
}

async function savedCopy(store: DocStore, { path, baseHash }: LinkRequest) {
  const doc = await store.read(path);
  if (doc.hash !== baseHash) throw changed();
  const file = await store.resolveFile(path);
  const found = await mirrorAbove(file);
  if (file !== join(store.root, path) || (found && isWithin(file, found.folder))) throw changed();
  const mirror = found && [found.root, found.folder, found.record.site, found.record.spaceId, found.record.accountId];
  const files = await pictureHashes(store, doc);
  const key = hashText(JSON.stringify([file, baseHash, [...files].sort(), mirror]));
  return { doc, found, key };
}

/** Build the same review twice, without importing files or sending local text to Confluence. */
async function reviewLink(store: DocStore, request: LinkRequest, links: PageLinks) {
  const { site, pageId } = exactAddress(request.url);
  const { path } = request;
  const { doc, found, key } = await savedCopy(store, request);
  const seen = (await links.all())[path] ?? null;
  if (seen && (seen.source || seen.replacement || seen.isGuess || seen.site !== site || seen.pageId !== pageId)) throw changed();
  const session = await openSessionOn(site);
  if (!session) throw new PublishError("not-connected", "Connect to the site that has the original page.");
  const { client, person: { accountId } } = session;
  const live = await client.body(pageId).catch((error: unknown) => {
    if (error instanceof ConfluenceError && error.status === 404) throw changed();
    throw error;
  });
  const { page } = live;
  const { spaceId, title, version, url } = page;
  const address = exactAddress(url);
  if (!accountId || !spaceId || address.site !== site || address.pageId !== pageId || !Number.isSafeInteger(version) || version < 1) throw changed();
  if (seen && (seen.spaceId !== spaceId || seen.version > version)) throw changed();
  const source = { ...await new ImportSources(client, accountId, !!found).forPage(page), reviewOnly: true as const };
  // An existing link still needs its original version and losses, even when the live page has newer edits.
  const baseline = seen ? null : originalsForLink(live, path, store.root, site);
  const hash = baseline && baseline.markdown === doc.markdown && !baseline.lost.length ? doc.hash : "";
  const link: PageLink = seen ? { ...seen, url, source } : { site, pageId, spaceId, url, source, version, hash, lost: baseline?.lost };
  const mirror = await originalMirror(store, path, link, found);
  if (mirror) assertAccount(mirror.record, { site, accountId });
  const approval = hashText(JSON.stringify(["link-original", key, seen, source, page, live.body]));
  const preview = { site, pageId, spaceId, title, version, url, trail: source.trail, approval };
  return { preview, client, page, key, seen, link, originals: baseline?.originals };
}

/** Confirmation changes only the private page link. A separate comparison still precedes an update or replacement. */
export async function linkOriginal(store: DocStore, request: LinkRequest) {
  const links = new PageLinks(store.root, "inclusive");
  const { preview, client, page, key, seen, link, originals } = await reviewLink(store, request, links);
  if (request.approval === undefined) return preview;
  if (preview.approval !== request.approval) throw changed();
  const { path } = request;
  const release = await links.claimPage(link.site, link.pageId);
  if (!release) throw new PublishError("busy", "Another window is working on this page. Try again when it finishes.");
  try {
    const finish = await links.claim(path);
    if (!finish) throw new PublishError("busy", "Another window is working on this document. Try again when it finishes.");
    try {
      if (JSON.stringify(await client.page(page.id)) !== JSON.stringify(page)) throw changed();
      const current = await savedCopy(store, request);
      if (current.key !== key) throw changed();
      await originalMirror(store, path, link, current.found);
      if (!(await links.swap(path, seen, link, originals))) throw changed();
      return preview;
    } finally {
      await finish();
    }
  } finally {
    await release();
  }
}
