import { join } from "node:path";
import { hashText } from "../core/parse.js";
import type { Doc } from "../core/types.js";
import type { DocStore } from "../server/store.js";
import { hashFiles } from "./addresses.js";
import type { AdfNode } from "./adf.js";
import { ConfluenceError, type Page } from "./client.js";
import type { PageLink, PageLinks } from "./links.js";
import type { Session } from "./mirror.js";
import { summarizeLosses } from "./originals.js";
import { pathOf, type Publisher, PublishError } from "./publish.js";
import { adfToMarkdown } from "./to-markdown.js";

export type ComparisonMode = "update" | "replace";
export interface PageContext {
  session: Session;
  store: DocStore;
  path: string;
  publisher: Publisher;
  links: PageLinks;
}

export interface Comparison {
  beforeTitle: string;
  afterTitle: string;
  before: string;
  after: string;
  version: number;
  url: string;
  notes: string[];
  approval: string;
}

export function pictureHashes(store: DocStore, doc: Doc): Promise<Map<string, string>> {
  return hashFiles(store, doc.assets.flatMap(({ kind, src }) => kind === "image" && src.startsWith("/files/") ? [pathOf(src)] : []));
}

const changed = () => new PublishError("plan-changed", "The page or the local document changed. Review the comparison again.");

const pageGone = (isMirrored: boolean) => isMirrored
  ? new PublishError("plan-changed", "Its page was deleted in Confluence. Choose Sync now, then put it back or delete the doc too.")
  : new PublishError("page-gone", "Confluence cannot find this page any more. It may have been deleted, or hidden from your account.");

/** Render both sides with the same converter. The title has its own row in the comparison. */
function textOf(content: AdfNode[]) {
  const targets = { link: (url: string) => url, picture: (id: string) => id ? "attachment:" + id : null };
  const { markdown, lost } = adfToMarkdown("", content, targets);
  return { text: markdown.replace(/^#[^\n]*\n\n?/, "").trimEnd(), lost };
}

async function livePage({ session: { client } }: PageContext, id: string, spaceId: string, gone = changed) {
  try {
    const { page, body } = await client.body(id);
    if (page.spaceId !== spaceId) throw changed();
    return { page, body: textOf(body.content) };
  } catch (error: unknown) {
    if (error instanceof ConfluenceError && error.status === 404) throw gone();
    throw error;
  }
}

type LivePage = Awaited<ReturnType<typeof livePage>>;

/** On resume the copy may already have the reviewed body. Finishing only renames it and completes the handoff. */
async function afterHandoff(context: PageContext, link: PageLink, doc: Doc, fresh: LivePage) {
  const previous = link.replacement!;
  const old = await context.session.client.page(previous.from);
  const before = old ? await livePage(context, previous.from, link.spaceId) : fresh;
  const title = previous.docTitle === doc.title || previous.temporary === doc.title ? previous.title : doc.title;
  const note = old
    ? "The replacement already has its content. Later edits to this document need a separate update."
    : "The original is no longer available. Both columns show the saved replacement before its final rename.";
  return { before, after: fresh.body, title, notes: [note] };
}

async function proposed(context: PageContext, link: PageLink, doc: Doc, live: LivePage, files: ReadonlyMap<string, string>) {
  if (link.replacement?.to === link.pageId) return afterHandoff(context, link, doc, live);
  const draft = await context.publisher.draft(doc, link, live.page, files);
  if (!draft.isFormatted) throw new PublishError("cannot-format", "Galley could not format this document. Try again before sending it.");
  const after = textOf(draft.finish(new Map()).content);
  const notes = [...summarizeLosses(draft.losses), ...draft.notes.filter((note) => note.level === "warning").map((note) => note.message)];
  if (draft.assets.length) notes.push("New pictures and diagrams appear as labels until they upload.");
  return { before: live, after, title: draft.title, notes };
}

/** The browser receives only display text and an opaque approval. Rebuild it from fresh data at send time. */
export async function comparePage(context: PageContext, mode: ComparisonMode, approval?: string) {
  const { path, publisher, store, links, session } = context;
  const mirror = await publisher.maySend(path);
  const [doc, records] = await Promise.all([store.read(path), links.all()]);
  const link = records[path];
  publisher.assertOriginalLink(link);
  if (!link) throw new PublishError("new-page", "This document has no linked Confluence page.");
  if (link.site !== session.site || (mirror && mirror.spaceId !== link.spaceId)) throw changed();
  if (link.replacement && mode !== "replace") throw new PublishError("source-changed", "Finish or cancel the replacement first.");
  const files = publisher.original?.files ?? await pictureHashes(store, doc);
  // Once reviewed, a page that went away is a change like any other. An original in another space is never made again.
  const canRemake = approval === undefined && mode === "update" && !link.source;
  const live = await livePage(context, link.pageId, link.spaceId, canRemake ? () => pageGone(mirror !== null) : undefined);
  const { before, after, title, notes } = await proposed(context, link, doc, live, files);
  const omitted = [...new Set([...before.body.lost, ...after.lost])];
  if (omitted.length) notes.push("Markdown cannot show all of the following here — " + omitted.join(", ") + ".");
  const display = {
    beforeTitle: before.page.title, afterTitle: title, before: before.body.text, after: after.text,
    url: before.page.url, version: before.page.version, notes: [...new Set(notes)],
  };
  const facts = [
    mode, join(store.root, path), session.site, session.person.accountId, publisher.original?.key, link, doc.hash,
    [...files].sort(), before.page, live.page, display,
  ];
  const comparison: Comparison = { ...display, approval: hashText(JSON.stringify(facts)) };
  if (approval !== undefined && comparison.approval !== approval) throw changed();
  const page: Page = live.page;
  return { comparison, reviewed: { page, files, agreesToGuess: false } };
}
