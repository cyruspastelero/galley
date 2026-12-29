import { extname, join } from "node:path";
import { hashText } from "../core/parse.js";
import type { Doc, Note } from "../core/types.js";
import { type DocStore, StoreError } from "../server/store.js";
import type { AdfNode } from "./adf.js";
import { type ConfluenceClient, ConfluenceError, type Page, type Person } from "./client.js";
import { saysTheSame } from "./compare.js";
import { filesIn, macrosTiedTo, moveBlocks } from "./fresh-body.js";
import type { PageLink, PageLinks, Replacement } from "./links.js";
import { losesMoreThanComments, type Originals, summarizeLosses } from "./originals.js";
import type { Draft } from "./page-body.js";
import { PICTURE_TYPES, PublishError, type Publisher, type PublishRequest } from "./publish.js";

export interface ReplacePlan {
  /** Send it back to do exactly this. */
  approval: string;
  path: string;
  title: string;
  /** The page as it is now. */
  url: string;
  /** Everybody else that Confluence lists on it. */
  names: string[];
  /** False when only this person is listed. */
  isNeeded: boolean;
  /** True when an earlier try stopped halfway. The same new page is finished. */
  isContinuing: boolean;
  /** Pages that move under the new one. */
  children: string[];
  /** What a new page cannot take along, in words. */
  lost: string[];
  /** Docs whose pages link to the old address, until they are published again. */
  linkedFrom: string[];
  /** Why the old page will not go to the trash. Empty when it will. */
  keepsOld: string;
  /** Why it cannot be done now. Empty when it can. */
  blocked: string;
}
export interface ReplaceResult {
  path: string;
  title: string;
  /** The new page, or the old one when there is no new one yet. */
  url: string;
  oldUrl: string;
  /** What was done, in words. */
  done: string[];
  /** True when the new page has the title, and the old one is gone. */
  isFinished: boolean;
  /** Why it stopped, and what there is now. Null when nothing went wrong. */
  failed: string | null;
  /** Everybody else that is listed on the new page. */
  names: string[];
}
export interface ReplaceOptions {
  /** False on the command line, which cannot draw diagrams. */
  canDraw: boolean;
  /** Do it even though only this person is listed. */
  isAnyway: boolean;
  pictures: PublishRequest["pictures"];
}
interface Prepared {
  plan: ReplacePlan;
  doc: Doc;
  link: PageLink;
  /** Null once it is gone. */
  old: Page | null;
  children: { id: string; title: string }[];
  /** Null when the doc has moved to the new page already. */
  draft: Draft | null;
}

const LOST = [
  "The address of the page changes. Links to it from elsewhere lead to the old one.",
  "Comments, likes, labels, watchers and the page history stay with the old page.",
];
const PLACEHOLDER = JSON.stringify({ type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "This page is being made. Its text comes in a moment." }] }] });
const MAX_TITLE = 200;
const running = new Set<string>();

/** The same on every try, so a copy that was already made is found again, even when Confluence's answer got lost. */
const temporaryTitle = (title: string, oldId: string): string => `${title.slice(0, MAX_TITLE)} (new copy of ${oldId})`;

/**
 * Puts a new page in place of an old one, because Confluence never takes a name off the contributors of a page. The doc
 * moves over only once the new page holds everything, and the old one goes to the trash after that.
 */
export class Replacer {
  constructor(
    private readonly client: ConfluenceClient,
    private readonly person: Person,
    private readonly site: string,
    private readonly store: DocStore,
    private readonly links: PageLinks,
    private readonly publisher: Publisher,
  ) {}

  async plan(path: string, options: Pick<ReplaceOptions, "canDraw">): Promise<ReplacePlan> {
    return (await this.prepare(path, options.canDraw)).plan;
  }

  async apply(path: string, approval: string, options: ReplaceOptions): Promise<ReplaceResult> {
    const key = join(this.store.root, path);
    if (running.has(key)) throw new PublishError("busy", "This page is already being replaced.");
    running.add(key);
    try {
      const prepared = await this.prepare(path, options.canDraw);
      const { plan, draft } = prepared;
      if (plan.approval !== approval) throw new PublishError("plan-changed", "Something changed after you saw the plan. Look at the new one, then try again.", plan.url);
      if (plan.blocked) throw new PublishError("cannot-replace", plan.blocked, plan.url);
      if (!plan.isNeeded && !options.isAnyway) throw new PublishError("not-needed", "Only you are listed on this page, so a new one changes nothing.", plan.url);
      if (draft && this.undrawn(draft, options.pictures)) throw new PublishError("cannot-replace", "One of its diagrams or pictures could not be drawn, so nothing was changed.", plan.url);
      return await this.run(prepared, options);
    } finally {
      running.delete(key);
    }
  }

  private async prepare(path: string, canDraw: boolean): Promise<Prepared> {
    const mirror = await this.publisher.maySend(path);
    const doc = await this.store.read(path);
    const link = (await this.links.all())[path];
    if (!link) throw new PublishError("new-page", "This doc has no page in Confluence yet.");
    if (link.site !== this.site) throw new PublishError("wrong-site", `Its page is on ${link.site}, but you are connected to ${this.site}.`, link.url);
    const hasMoved = link.replacement !== undefined && link.pageId === link.replacement.to;
    const old = await this.client.page(hasMoved ? link.replacement!.from : link.pageId);
    const base = { path, title: link.replacement?.title ?? doc.title, url: old?.url ?? link.url, isContinuing: link.replacement !== undefined, linkedFrom: await this.linkedFrom(path) };
    if (!old && !hasMoved) throw new PublishError("cannot-replace", "Its page is not in Confluence any more. Publish or push the doc to make a new one.", link.url);

    const everything = old ? await this.client.children("pages", old.id) : [];
    const children = everything.filter(({ type }) => type === "page");
    const keepsOld = old ? await this.whyKept(old, link.replacement, hasMoved) : "";
    const names = old ? await this.names(old.id) : [];
    const draft = hasMoved || !old ? null : await this.publisher.draft(doc, link, old);
    const other = everything.find(({ type }) => type !== "page");
    const blocked =
      (link.isGuess ? "Galley only guesses which page this doc is. Review the changes and push them first." : "") ||
      (mirror && old && old.spaceId !== mirror.spaceId ? `Its page is not in "${mirror.spaceName}", the space this folder copies.` : "") ||
      (other ? `"${other.title}" is under it, and only Confluence can move that. Move it there first.` : "") ||
      (draft && old ? await this.whyNot(doc, link, old, draft, canDraw) : "");
    const plan = {
      ...base,
      names,
      isNeeded: names.length > 0 || base.isContinuing,
      children: children.map(({ title }) => title).sort(),
      lost: hasMoved ? [] : LOST,
      keepsOld,
      blocked,
    };
    const facts = [plan, doc.hash, old?.id, old?.version, link.version, children.map(({ id }) => id)];
    return { plan: { approval: hashText(JSON.stringify(facts)), ...plan }, doc, link, old, children, draft };
  }

  /** What must be settled before anything is made. */
  private async whyNot(doc: Doc, link: PageLink, old: Page, draft: Draft, canDraw: boolean): Promise<string> {
    if (old.version !== link.version) return "Someone edited this page in Confluence. Bring that version here first, or the new page would miss it.";
    if ((await this.client.space(old.spaceId)).homePageId === old.id) return "This is the home page of the space, and only Confluence can replace that.";
    if ((await this.client.restrictionState(old.id)) !== "OPEN") return "Only some people may see or edit this page. A new page would be open to everyone in the space. Lift that limit in Confluence first, or keep the page.";
    if (!draft.isFormatted) return "Galley could not format this doc. Split it into smaller docs.";
    const losses = draft.losses.filter(losesMoreThanComments);
    if (losses.length) return `${summarizeLosses(losses).join(" ")} Publish the doc first to decide about that.`;
    const missing = doc.notes.find(({ message }) => message.endsWith("is missing from this folder."));
    if (missing) return missing.message;
    if (!canDraw && this.undrawn(draft, new Map())) return "It has a diagram or picture that only the app can draw. Do this from the app.";
    const { content } = draft.finish(new Map());
    const macros = [...new Set(macrosTiedTo(old.id, content))];
    if (macros.length) return `It has parts that depend on the old page: ${macros.join(", ")}. On a new page they would break. Redraw or remove them first.`;
    const own = new Set((await this.client.attachments(old.id)).map(({ fileId }) => fileId));
    if (filesIn(content).some((file) => !own.has(file))) return "It shows a picture or file that belongs to another page, so Galley cannot copy it. Add that picture to this page first.";
    const taken = await this.client.pageByTitle(old.spaceId, temporaryTitle(draft.title, old.id));
    return taken && taken.authorId !== this.person.accountId ? `Somebody else made a page called "${taken.title}". Rename it first.` : "";
  }

  private undrawn({ assets }: Draft, pictures: PublishRequest["pictures"]): boolean {
    return assets.some(({ index, kind, src }) => !pictures.has(index) && (kind === "diagram" || !PICTURE_TYPES[extname(src).toLowerCase()]));
  }

  private async whyKept(old: Page, replacement: Replacement | undefined, hasMoved: boolean): Promise<string> {
    const reason = await this.client.whyNotDelete(old);
    if (reason) return `${reason} The old page stays at ${old.url}. Delete or rename it there, then run this again.`;
    return hasMoved && replacement && old.version !== replacement.version ? `Someone edited the old page after it was copied. Compare it with the new one, then delete it yourself: ${old.url}` : "";
  }

  private async names(pageId: string): Promise<string[]> {
    const others = (await this.client.contributors(pageId)).filter((id) => id !== this.person.accountId);
    const names = await Promise.all(others.map(async (id) => (await this.client.displayName(id)) ?? "Somebody whose name is hidden"));
    return names.sort();
  }

  private async linkedFrom(path: string): Promise<string[]> {
    const file = join(this.store.root, path);
    const found: string[] = [];
    for (const [other, link] of Object.entries(await this.links.all())) {
      if (other === path || other.startsWith(".galley/")) continue;
      const originals = await this.links.originals(link);
      if (originals && Object.hasOwn(originals.targets, file)) found.push(other);
    }
    return found.sort();
  }

  private async run({ plan, doc, link, old, children, draft }: Prepared, { pictures }: ReplaceOptions): Promise<ReplaceResult> {
    const done: string[] = [];
    const result = (values: Partial<ReplaceResult> = {}): ReplaceResult => ({ path: doc.path, title: plan.title, url: link.url, oldUrl: old?.url ?? "", done, isFinished: false, failed: null, names: [], ...values });
    let fresh: Page | null = null;
    try {
      let current = link;
      if (draft && old) {
        fresh = await this.make(doc, link, old, draft);
        done.push(`Made the new page: ${fresh.url}`);
        current = await this.fill(doc, link, old, draft, fresh, pictures);
        fresh = await this.client.page(fresh.id);
        done.push("Copied the text, pictures and files, and compared them.");
      } else fresh = await this.client.page(link.pageId);
      if (!fresh) throw new PublishError("cannot-replace", "The new page is not in Confluence any more.");
      for (const child of children) await this.moveChild(child, fresh.id);
      if (children.length) done.push(`Moved ${children.length} ${children.length === 1 ? "page" : "pages"} under it.`);
      if (old && !plan.keepsOld) {
        await this.client.trashPage({ id: old.id, version: current.replacement?.version ?? old.version }, new Set(children.map(({ id }) => id)));
        done.push("Put the old page in Confluence's trash.");
      }
      const title = await this.giveTitle(doc.path, current, fresh);
      if (title === null) return result({ url: fresh.url, names: await this.names(fresh.id) });
      done.push(`Gave the new page the title "${title.title}".`);
      return result({ url: title.url, isFinished: true, names: await this.names(fresh.id) });
    } catch (error: unknown) {
      const isExpected = error instanceof ConfluenceError || error instanceof PublishError || error instanceof StoreError;
      if (!isExpected) throw error;
      const now = done.some((step) => step.includes("trash")) ? "The old page is in Confluence's trash, and the new one is complete." : "The old page is still whole.";
      return result({ failed: `${error.message} ${now} Run this again to go on with the same new page.`, ...(fresh ? { url: fresh.url } : {}) });
    }
  }

  /** The new page, still under another title: titles are unique in a space. One from an earlier try is used again. */
  private async make(doc: Doc, link: PageLink, old: Page, draft: Draft): Promise<Page> {
    const temporary = temporaryTitle(draft.title, old.id);
    const before = link.replacement;
    const replacement: Replacement = { from: old.id, fromUrl: old.url, version: old.version, to: before?.to ?? "", temporary: before?.temporary ?? temporary, title: draft.title };
    // Noted before the page exists, so a sync never takes it for one that somebody made.
    await this.links.set(doc.path, { ...link, replacement });
    const known = replacement.to ? await this.client.page(replacement.to) : null;
    const page =
      known ??
      (await this.client.pageByTitle(old.spaceId, replacement.temporary)) ??
      (await this.client.createPage(old.spaceId, old.parentId, { title: replacement.temporary, body: PLACEHOLDER }));
    if (page.id === old.id || page.authorId !== this.person.accountId) throw new PublishError("cannot-replace", `"${page.title}" is not a page Galley can use for this.`, page.url);
    await this.links.set(doc.path, { ...link, replacement: { ...replacement, to: page.id } });
    return page;
  }

  /** Puts everything on the new page, checks that it arrived, and only then makes it the page of the doc. */
  private async fill(doc: Doc, link: PageLink, old: Page, draft: Draft, page: Page, pictures: PublishRequest["pictures"]): Promise<PageLink> {
    const files = await this.copyFiles(old.id, page.id);
    const notes: Note[] = [];
    const finished = await this.publisher.finish(draft, page.id, pictures, notes, `new-${old.version}-`);
    const lacking = notes.find(({ message }) => /was not uploaded|did not list/.test(message));
    if (lacking) throw new PublishError("cannot-replace", lacking.message, page.url);
    const blocks = moveBlocks(finished.originals.blocks, { from: old, to: page, files });
    const content = blocks.length ? blocks.flatMap(({ nodes }) => nodes) : finished.content;
    const own = new Set((await this.client.attachments(page.id)).map(({ fileId }) => fileId));
    if (filesIn(content).some((file) => !own.has(file))) throw new PublishError("cannot-replace", "A picture did not arrive on the new page.", page.url);

    const written = await this.client.updatePage((await this.client.page(page.id)) ?? page, { title: page.title, body: JSON.stringify({ type: "doc", version: 1, content }) });
    const { page: read, body } = await this.client.body(page.id);
    const arrived = (body as AdfNode | null)?.content ?? [];
    const isSame = saysTheSame(content, arrived, (href) => href) && JSON.stringify(filesIn(content)) === JSON.stringify(filesIn(arrived));
    if (!isSame) throw new PublishError("cannot-replace", "What Confluence shows on the new page is not the same as what was sent.", page.url);
    if (old.parentId) await this.client.movePage(page.id, old.id, "after");
    const now = await this.client.attachments(old.id);
    if (now.length !== files.size || now.some(({ fileId }) => !files.has(fileId))) throw new PublishError("cannot-replace", "The files on the old page changed while they were copied.", old.url);
    if ((await this.client.page(old.id))?.version !== old.version) throw new PublishError("edited-in-confluence", "Someone edited the old page while it was copied.", old.url);

    const { lost: _lost, isImported: _isImported, unlinked: _unlinked, ...rest } = link;
    const lost = finished.lost.filter((name) => name !== "inline comments");
    const originals: Originals = { ...finished.originals, title: { page: page.title, doc: doc.title }, blocks };
    const next: PageLink = {
      ...rest,
      pageId: page.id,
      url: written.url,
      version: read.version,
      hash: doc.hash,
      ...(lost.length ? { lost } : {}),
      ...(finished.isWhole ? { isImported: true } : {}),
      ...(draft.unlinked ? { unlinked: draft.unlinked } : {}),
      replacement: { from: old.id, fromUrl: old.url, version: old.version, to: page.id, temporary: page.title, title: draft.title },
    };
    await this.links.set(doc.path, next, originals);
    return (await this.links.all())[doc.path] ?? next;
  }

  /** Every file of the old page, because those go to the trash with it. Answers with the new ids by the old ones. */
  private async copyFiles(from: string, to: string): Promise<Map<string, string>> {
    const files = await this.client.attachments(from);
    for (const { id, name } of files) {
      // Also when an earlier try sent it: it may have changed since.
      await this.client.upload(to, name, PICTURE_TYPES[extname(name).toLowerCase()] ?? "application/octet-stream", await this.client.download(from, id));
    }
    const copied = await this.client.fileIds(to);
    return new Map(files.flatMap(({ name, fileId }) => (copied.has(name) ? [[fileId, copied.get(name)!] as const] : [])));
  }

  private async moveChild({ id, title }: { id: string; title: string }, to: string): Promise<void> {
    await this.client.movePage(id, to);
    if ((await this.client.page(id))?.parentId !== to) throw new PublishError("cannot-replace", `"${title}" did not move under the new page.`);
  }

  /** Null while another page still has the title. */
  private async giveTitle(path: string, link: PageLink, fresh: Page): Promise<Page | null> {
    const { replacement, ...rest } = link;
    if (!replacement) return fresh;
    let page = fresh;
    const originals = await this.links.originals(link);
    if (fresh.title === replacement.temporary) {
      const holder = await this.client.pageByTitle(fresh.spaceId, replacement.title);
      if (holder && holder.id !== fresh.id) return null;
      const { page: current, body } = await this.client.body(fresh.id);
      page = await this.client.updatePage(current, { title: replacement.title, body: JSON.stringify(body) });
      // An edit made in Confluence meanwhile must still be noticed.
      if (current.version === link.version) rest.version = page.version;
    }
    const title = originals && originals.title.page === replacement.temporary ? { ...originals.title, page: page.title } : originals?.title;
    await this.links.set(path, { ...rest, url: page.url, replacement: undefined }, originals && title ? { ...originals, title } : undefined);
    return page;
  }
}
