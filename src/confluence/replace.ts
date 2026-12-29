import { randomUUID } from "node:crypto";
import { extname, join } from "node:path";
import { hashText } from "../core/parse.js";
import type { Doc, Note } from "../core/types.js";
import { type DocStore, StoreError } from "../server/store.js";
import type { AdfNode } from "./adf.js";
import { type Belongings, commentsOf, copyBelongings, lostBelongings, otherOwner, readBelongings, RefusedError, tooLarge } from "./belongings.js";
import { type Attachment, type ConfluenceClient, ConfluenceError, type Page, type Person } from "./client.js";
import { saysTheSame } from "./compare.js";
import { filesIn, macrosTiedTo, moveBlocks, moveNodes } from "./fresh-body.js";
import { addressesOf, bareAttachmentId, type FormerPage, type Move, usesFilesOf } from "./fresh-links.js";
import type { PageLink, PageLinks, Replacement } from "./links.js";
import { losesMoreThanComments, type Originals, summarizeLosses } from "./originals.js";
import type { Draft } from "./page-body.js";
import { changedCopies, changedSince, copyFiles, sortChanged } from "./page-files.js";
import { checkDrawings, PICTURE_TYPES, PublishError, type Publisher, type PublishRequest } from "./publish.js";
import { Access, levelChange, levelConflict } from "./replace-access.js";
import { isOurCopy, otherAuthor, placeholder, titleConflict } from "./replace-copy.js";

export interface ReplacePlan {
  /** The signed-in creator of the new page, and who created the original if different. */
  newAuthor: string;
  previousAuthor: string;
  changeAuthor: boolean;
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
  /** Docs whose pages show, or lead to, files of the old page. Those parts break when it goes. */
  filesUsedBy: string[];
  /** Files that came to the old page after the copy was made. They are copied too. */
  newFiles: string[];
  /** What happens to the data classification, in words. Empty when nothing does. */
  classification: string;
  /** True while the half-made new page can still be dropped. See replace-cancel.ts. */
  canCancel: boolean;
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
  /** Explicitly confirm replacing one other creator's page, only in the connected person's personal space. */
  changeAuthor?: boolean;
  /** False on the command line, which cannot draw diagrams. */
  canDraw: boolean;
  /** Do it even though only this person is listed. */
  isAnyway: boolean;
  pictures: PublishRequest["pictures"];
  /** Local picture hashes from the single-page comparison. */
  reviewedFiles?: ReadonlyMap<string, string>;
}
interface Prepared {
  plan: ReplacePlan;
  doc: Doc;
  link: PageLink;
  /** Null once it is gone. */
  old: Page | null;
  children: { id: string; title: string }[];
  /** What the old page has besides its text. Null once it is gone. */
  belongings: Belongings | null;
  /** Came to the old page after the copy was made. */
  added: Attachment[];
  /** False when nothing is left that could go to the new page, or to the trash. */
  isAtRisk: boolean;
  /** Null when the doc has moved to the new page already. */
  draft: Draft | null;
}

interface Filling extends Pick<ReplaceOptions, "pictures" | "reviewedFiles"> {
  doc: Doc;
  link: PageLink;
  old: Page;
  draft: Draft;
  page: Page;
  belongings: Belongings;
  access: Access;
}

const LOST = [
  "The address of the page changes. Links to it from elsewhere lead to the old one.",
  "Comments, likes, watchers, stars, the status, the page history and changes that nobody published yet don't come along. Neither do labels and comments on its files, or things that apps keep with the page.",
];
const NOT_LOOKED_AT = "Galley only checked the pages it has docs of. Others may show files of this page, and lose them.";
const MAX_TITLE = 200;
const MOVED = "The doc was moved or published by something else meanwhile.";
const NEW_TITLE = "Someone changed the title of the new page. Check the page before continuing.";

const namesOf = (files: readonly Attachment[]): string => files.map(({ name }) => name).join(", ");

/** The doc can be replaced more than once, and its text can have an address from each time. */
function formerPages(before: readonly FormerPage[], { from, attachments, names }: Move): FormerPage[] {
  const onward = (ids: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(ids).flatMap(([id, next]) => (attachments.has(next) ? [[id, attachments.get(next)!]] : [])));
  return [...before.map((page) => ({ ...page, attachments: onward(page.attachments) })), { id: from.id, attachments: Object.fromEntries(attachments), names: [...names] }];
}

export const editedText = ({ url }: Page): string => `Somebody edited the new page before it was finished: ${url}. Keep what you need from it, delete that page yourself, and run this again.`;

/** The same on every try, so a copy that was already made is found again, even when Confluence's answer got lost. */
export const temporaryTitle = (title: string, oldId: string): string => `${title.slice(0, MAX_TITLE)} (new copy of ${oldId})`;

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

  async plan(path: string, options: Pick<ReplaceOptions, "canDraw" | "changeAuthor">): Promise<ReplacePlan> {
    return (await this.prepare(path, options)).plan;
  }

  async apply(path: string, approval: string, options: ReplaceOptions): Promise<ReplaceResult> {
    const release = await this.links.claim(path);
    if (!release) throw new PublishError("busy", "This page is already being replaced or published.");
    try {
      const prepared = await this.prepare(path, options);
      const { plan, draft } = prepared;
      if (plan.approval !== approval) throw new PublishError("plan-changed", "Something changed after you saw the plan. Look at the new one, then try again.", plan.url);
      if (plan.blocked) throw new PublishError("cannot-replace", plan.blocked, plan.url);
      if (!plan.isNeeded && !options.isAnyway) throw new PublishError("not-needed", "Only you are listed on this page, so a new one changes nothing.", plan.url);
      checkDrawings(prepared.doc, options.pictures);
      if (draft && this.undrawn(draft, options.pictures)) throw new PublishError("cannot-replace", "One of its diagrams or pictures could not be drawn, so nothing was changed.", plan.url);
      await this.publisher.verifyOriginal();
      return await this.run(prepared, options);
    } finally {
      await release();
    }
  }

  private async prepare(path: string, { canDraw, changeAuthor, reviewedFiles }: Pick<ReplaceOptions, "canDraw" | "changeAuthor" | "reviewedFiles">): Promise<Prepared> {
    const mirror = await this.publisher.maySend(path);
    const doc = await this.store.read(path);
    const link = (await this.links.all())[path];
    this.publisher.assertOriginalLink(link);
    if (!link) throw new PublishError("new-page", "This doc has no page in Confluence yet.");
    if (link.site !== this.site) throw new PublishError("wrong-site", `Its page is on ${link.site}, but you are connected to ${this.site}.`, link.url);
    const hasMoved = link.replacement !== undefined && link.pageId === link.replacement.to;
    const oldId = hasMoved ? link.replacement!.from : link.pageId;
    const old = await this.client.page(oldId);
    if (old || !hasMoved) this.publisher.assertOriginalPage(old, oldId);
    if (!old && !hasMoved) throw new PublishError("cannot-replace", "Its page is not in Confluence any more. Publish or push the doc to make a new one.", link.url);

    const everything = old ? await this.client.children("pages", old.id) : [];
    const children = everything.filter(({ type }) => type === "page");
    const belongings = old ? await readBelongings(this.client, old.id) : null;
    const fresh = link.replacement?.to ? await this.client.page(link.replacement.to) : null;
    if (fresh) this.publisher.assertOriginalPage(fresh, link.replacement!.to);
    const isGone = hasMoved && old !== null && fresh === null;
    const level = fresh ? await this.client.classification(fresh.id) : null;
    const since = hasMoved && belongings && !isGone ? sortChanged(link.replacement?.copied ?? [], belongings.files, await this.client.allAttachments(link.pageId), link.replacement?.copies ?? []) : { added: [], changed: [] };
    const previousAuthor = old && old.authorId !== this.person.accountId ? (await this.client.displayName(old.authorId)) ?? "a hidden account" : "";
    const replacingAs = changeAuthor && previousAuthor ? this.person.accountId : undefined;
    const keepsOld = old ? await this.whyKept(old, link.replacement, hasMoved, since, replacingAs) : "";
    const names = old ? await this.names(old.id) : [];
    const draft = hasMoved || !old ? null : await this.publisher.draft(doc, link, old, this.publisher.original?.files ?? reviewedFiles);
    const previous = link.replacement;
    const title = draft?.title ?? (previous && (previous.docTitle === doc.title || previous.temporary === doc.title) ? previous.title : doc.title);
    const base = { path, title, url: old?.url ?? link.url, isContinuing: previous !== undefined };
    // Once the doc has moved and the old page stays anyway, there may be nothing left that could leak.
    const isEdited = !hasMoved && fresh !== null && !(await isOurCopy(this.client, fresh, previous));
    const isAtRisk = old !== null && (!hasMoved || !keepsOld || children.length > 0 || since.added.length > 0);
    const other = everything.find(({ type }) => type !== "page");
    const blocked =
      (isGone ? `The new page is not in Confluence any more, and the old one still is: ${old.url}. Restore the new page from the trash of the space, then run this again.` : "") ||
      (this.publisher.original ? await this.originalBlock(link, old, fresh, title, keepsOld) : "") ||
      (fresh && fresh.authorId !== this.person.accountId ? otherAuthor(fresh) : "") ||
      (isEdited && fresh ? editedText(fresh) : "") ||
      (isAtRisk && old && belongings ? await new Access(this.client, old, belongings.level, this.person.accountId).whyNot(fresh?.id ?? null, "made") : "") ||
      levelConflict(belongings?.level ?? null, level, link.replacement?.level) ||
      (link.isGuess ? "Galley only guesses which page this doc is. Review the changes and push them first." : "") ||
      (mirror && old && old.spaceId !== mirror.spaceId ? `Its page is not in "${mirror.spaceName}", the space this folder copies.` : "") ||
      (other ? `"${other.title}" is under it, and only Confluence can move that. Move it there first.` : "") ||
      (await titleConflict(this.client, title, old, fresh)) ||
      (draft && old && belongings ? await this.whyNot(doc, link, old, draft, belongings.files, canDraw) : "");
    const plan = {
      ...base,
      names,
      newAuthor: this.person.displayName,
      previousAuthor,
      changeAuthor: !!replacingAs && !keepsOld,
      isNeeded: names.length > 0 || !!previousAuthor || base.isContinuing,
      children: children.map(({ title }) => title).sort(),
      lost: old && belongings ? await this.lost(old, belongings, link.replacement, draft, keepsOld !== "") : [],
      ...(await this.mentions(path, old && !keepsOld ? old.id : null)),
      newFiles: since.added.map(({ name }) => name),
      classification: levelChange(belongings?.level ?? null, level),
      canCancel: base.isContinuing && !hasMoved,
      keepsOld,
      blocked,
    };
    const facts = [plan, doc.hash, old?.id, old?.authorId, old?.spaceId, old?.version, link.version, children.map(({ id }) => id), belongings, level, old?.parentId, fresh?.id, fresh?.version, this.person.accountId];
    if (this.publisher.original) facts.push(await this.publisher.originalReview(doc.hash));
    return { plan: { approval: hashText(JSON.stringify(facts)), ...plan }, doc, link, old, children, belongings, added: since.added, isAtRisk, draft };
  }

  /** An explicit replacement must be able to trash the original before it creates a page or moves children. */
  private async originalBlock(link: PageLink, old: Page | null, fresh: Page | null, title: string, keepsOld: string): Promise<string> {
    if (keepsOld) return keepsOld;
    const { replacement } = link;
    if (!replacement?.to) return "";
    if (!fresh) return "Confluence cannot find the new page. Check your access before continuing.";
    if (link.pageId !== replacement.to) return "";
    if (fresh.title !== replacement.temporary && fresh.title !== title) return NEW_TITLE;
    if (!old) return (await this.checkTrash(replacement.from, link.spaceId)) || this.client.whyNotDelete(fresh);
    return fresh.version === link.version ? "" : "Someone edited the new page. Compare the two pages before continuing.";
  }

  /** Only needed when the original disappeared without a successful DELETE response. */
  private async checkTrash(id: string, spaceId: string): Promise<string> {
    const page = await this.client.pageStatus(id);
    if (page?.spaceId === spaceId && (page.status === "trashed" || page.status === "deleted")) return "";
    return "Confluence could not confirm that the original went to the trash. Check the page and your access before continuing.";
  }

  /** Everything the new page will not have, in words. */
  private async lost(old: Page, belongings: Belongings, replacement: Replacement | undefined, draft: Draft | null, staysThere: boolean): Promise<string[]> {
    // A trial run. What still names the old page afterwards cannot be changed.
    const trial: Move = {
      from: old,
      to: { id: "new", url: old.url.replace(/\/pages\/\d+.*$/, "/pages/new") },
      files: new Map(belongings.files.map(({ fileId }) => [fileId, fileId])),
      attachments: new Map(belongings.files.map(({ id }) => [bareAttachmentId(id), "new"])),
      names: new Set(belongings.files.map(({ name }) => name)),
    };
    const tied = draft ? addressesOf(old.id, moveNodes(draft.finish(new Map()).content, trial)) : [];
    const owner = await otherOwner(this.client, old, this.person.accountId);
    return [
      ...LOST,
      ...lostBelongings(belongings, trial, replacement?.refused ?? []),
      ...(owner ? [`${owner} owns the old page. You will own the new one.`] : []),
      ...(tied.length ? [`These addresses in the text name the old page, and Galley cannot change them: ${tied.join(" ")}`] : []),
      ...(staysThere ? [] : [NOT_LOOKED_AT]),
    ];
  }

  /** What must be settled before anything is made. */
  private async whyNot(doc: Doc, link: PageLink, old: Page, draft: Draft, files: Attachment[], canDraw: boolean): Promise<string> {
    if (old.version !== link.version) return "Someone edited this page in Confluence. Bring that version here first, or the new page would miss it.";
    if ((await this.client.space(old.spaceId)).homePageId === old.id) return "This is the home page of the space, and only Confluence can replace that.";
    if (!draft.isFormatted) return "Galley could not format this doc. Split it into smaller docs.";
    const losses = draft.losses.filter(losesMoreThanComments);
    if (losses.length) return `${summarizeLosses(losses).join(" ")} Publish the doc first to decide about that.`;
    const missing = doc.notes.find(({ message }) => message.endsWith("is missing from this folder."));
    if (missing) return missing.message;
    if (!canDraw && this.undrawn(draft, new Map())) return "It has a diagram or picture that only the app can draw. Do this from the app.";
    const { content } = draft.finish(new Map());
    const macros = [...new Set(macrosTiedTo(old.id, content))];
    if (macros.length) return `It has parts that depend on the old page: ${macros.join(", ")}. On a new page they would break. Redraw or remove them first.`;
    const large = tooLarge(files);
    if (large.length) return `These files are over 50 MB, which is more than Galley can copy: ${namesOf(large)}. Make them smaller or remove them from the page first.`;
    const own = new Set(files.map(({ fileId }) => fileId));
    if (filesIn(content).some((file) => !own.has(file))) return "It shows a picture or file that belongs to another page, so Galley cannot copy it. Add that picture to this page first.";
    const taken = await this.client.pageByTitle(old.spaceId, link.replacement?.temporary ?? temporaryTitle(draft.title, old.id));
    if (!taken) return "";
    if (taken.authorId !== this.person.accountId) return otherAuthor(taken);
    if (await isOurCopy(this.client, taken, link.replacement)) return "";
    return `A page called "${taken.title}" already exists. Check it in Confluence before choosing another title.`;
  }

  private undrawn({ assets }: Draft, pictures: PublishRequest["pictures"]): boolean {
    return assets.some(({ index, kind, src }) => !pictures.has(index) && (kind === "diagram" || !PICTURE_TYPES[extname(src).toLowerCase()]));
  }

  private async whyKept(old: Page, replacement: Replacement | undefined, hasMoved: boolean, { added, changed }: { added: Attachment[]; changed: Attachment[] }, replacingAs?: string): Promise<string> {
    const reason = await this.client.whyNotDelete(old, replacingAs);
    if (reason) return `${reason} The old page stays at ${old.url}. Delete or rename it there, then run this again.`;
    const byHand = [...changed, ...tooLarge(added)];
    if (byHand.length) return `These files on the old page are not the same on the new one: ${namesOf(byHand)}. Bring them over, then delete the old page yourself: ${old.url}`;
    return hasMoved && replacement && old.version !== replacement.version ? `Someone edited the old page after it was copied. Compare it with the new one, then delete it yourself: ${old.url}` : "";
  }

  private async names(pageId: string): Promise<string[]> {
    const others = (await this.client.contributors(pageId)).filter((id) => id !== this.person.accountId);
    const names = await Promise.all(others.map(async (id) => (await this.client.displayName(id)) ?? "Somebody whose name is hidden"));
    return names.sort();
  }

  /** Other docs that lead to the page, and those that use its files. `oldId` is null when those files stay where they are. */
  private async mentions(path: string, oldId: string | null): Promise<Pick<ReplacePlan, "linkedFrom" | "filesUsedBy">> {
    const file = join(this.store.root, path);
    const [linkedFrom, filesUsedBy]: [string[], string[]] = [[], []];
    for (const [other, link] of Object.entries(await this.links.all())) {
      if (other === path || other.startsWith(".galley/")) continue;
      const originals = await this.links.originals(link);
      if (!originals) continue;
      if (Object.hasOwn(originals.targets, file)) linkedFrom.push(other);
      if (oldId && link.site === this.site && originals.blocks.some(({ nodes }) => usesFilesOf(oldId, nodes))) filesUsedBy.push(other);
    }
    return { linkedFrom: linkedFrom.sort(), filesUsedBy: filesUsedBy.sort() };
  }

  private async run({ plan, doc, link, old, children, belongings, added, isAtRisk, draft }: Prepared, { pictures, reviewedFiles }: ReplaceOptions): Promise<ReplaceResult> {
    const done: string[] = [];
    const result = (values: Partial<ReplaceResult> = {}): ReplaceResult => ({ path: doc.path, title: plan.title, url: link.url, oldUrl: old?.url ?? "", done, isFinished: false, failed: null, names: [], ...values });
    let fresh: Page | null = null;
    const access = old && belongings ? new Access(this.client, old, belongings.level, this.person.accountId) : null;
    try {
      let current = link;
      if (draft && old && belongings && access) {
        const made = await this.make(doc, link, old, draft, access, reviewedFiles);
        fresh = made.page;
        done.push(`Made the new page: ${fresh.url}`);
        current = await this.fill({ doc, link: made.link, old, draft, page: fresh, belongings, access, pictures, reviewedFiles });
        fresh = await this.client.page(fresh.id);
        this.publisher.assertOriginalPage(fresh, current.pageId);
        done.push("Copied the text, pictures and files, and compared them.");
      } else {
        fresh = await this.client.page(link.pageId);
        this.publisher.assertOriginalPage(fresh, link.pageId);
        if (fresh && access && isAtRisk) current = await this.giveLevel(doc.path, link, fresh.id, access, belongings);
        if (fresh && old && access && added.length) {
          current = await this.bringAdded(doc.path, current, old, fresh, access, added.filter((file) => !tooLarge([file]).length));
          done.push(`Copied the files that came later: ${namesOf(added)}.`);
        }
      }
      if (!fresh) throw new PublishError("cannot-replace", "The new page is not in Confluence any more.");
      if (fresh.authorId !== this.person.accountId) throw new PublishError("cannot-replace", otherAuthor(fresh), fresh.url);
      await this.assertTitle(plan.title, old, fresh);
      if (old && access) await this.moveChildren(children, old.id, fresh.id, access, done);
      if (old && belongings && access && !plan.keepsOld) {
        await Promise.all([
          access.assertSame(fresh.id, "ready"),
          this.assertNothingNew(old.id, current.replacement?.copied ?? [], belongings.comments),
          this.assertCopies(fresh.id, current.replacement),
          this.assertTitle(plan.title, old, fresh),
        ]);
        const verifyReview = reviewedFiles ? () => this.publisher.verifyReviewed(doc, reviewedFiles) : undefined;
        await this.trash(old, current, children, plan.changeAuthor, verifyReview);
        done.push("Put the old page in Confluence's trash.");
      }
      const title = await this.giveTitle(doc.path, current, fresh, plan.title);
      if (title === null) return result({ url: fresh.url, names: await this.names(fresh.id) });
      done.push(`Gave the new page the title "${title.title}".`);
      return result({ url: title.url, isFinished: true, names: await this.names(fresh.id) });
    } catch (error: unknown) {
      const isExpected = error instanceof ConfluenceError || error instanceof PublishError || error instanceof StoreError || error instanceof RefusedError;
      if (!isExpected) throw error;
      // Only for the wording. When it cannot be asked for, Galley has not deleted it.
      const isThere = !old || (await this.client.page(old.id).catch(() => old)) !== null;
      const now = this.publisher.original && !old ? "Confluence already reported the old page as trashed or deleted."
        : done.some((step) => step.includes("trash")) ? "The old page is in Confluence's trash, and the new one is complete."
        : isThere ? "The old page is still whole." : "Galley did not delete the old page.";
      return result({ failed: `${error.message} ${now} Run this again to go on with the same new page.`, ...(fresh ? { url: fresh.url } : {}) });
    }
  }

  private async trash(old: Page, link: PageLink, children: Prepared["children"], changeAuthor: boolean, verifyReview?: () => Promise<void>): Promise<void> {
    const replacement = changeAuthor ? { originalAuthor: old.authorId, accountId: this.person.accountId, copyId: link.pageId } : undefined;
    const checkRemaining = this.publisher.original ? (copy: Page | null) => this.verifyHandoff(link, copy) : undefined;
    let checked = false;
    const beforeDelete = this.publisher.original ? async () => {
      await this.publisher.verifyOriginal(link);
      checked = true;
    } : verifyReview;
    const version = link.replacement?.version ?? old.version;
    await this.client.trashPage({ id: old.id, version }, new Set(children.map(({ id }) => id)), { replacement, checkRemaining, beforeDelete });
    // trashPage returns without a write if Confluence no longer shows the page.
    if (this.publisher.original && !checked) {
      const reason = await this.checkTrash(old.id, link.spaceId);
      if (reason) throw new PublishError("cannot-replace", reason, old.url);
    }
  }

  private async verifyHandoff(link: PageLink, checked: Page | null): Promise<void> {
    const copy = checked ?? await this.client.page(link.pageId);
    this.publisher.assertOriginalPage(copy, link.pageId);
    if (!copy || copy.version !== link.version || copy.authorId !== this.person.accountId) {
      throw new PublishError("cannot-replace", "The new page changed before the original could go to the trash.");
    }
  }

  /** The new page, still under another title: titles are unique in a space. One from an earlier try is used again. */
  private async make(doc: Doc, link: PageLink, old: Page, draft: Draft, access: Access, reviewedFiles?: ReadonlyMap<string, string>): Promise<{ page: Page; link: PageLink }> {
    const temporary = temporaryTitle(draft.title, old.id);
    const before = link.replacement;
    const marker = before?.marker ?? randomUUID();
    const replacement: Replacement = { ...before, from: old.id, fromUrl: old.url, version: old.version, to: before?.to ?? "", temporary: before?.temporary ?? temporary, title: draft.title, marker };
    // Noted before the page exists, so a sync never takes it for one that somebody made.
    const noted = await this.swap(doc.path, link, { ...link, replacement });
    const known = replacement.to ? await this.client.page(replacement.to) : null;
    if (replacement.to) this.publisher.assertOriginalPage(known, replacement.to);
    const found = known ?? (await this.client.pageByTitle(old.spaceId, replacement.temporary));
    if (!found) await access.assertSame(null, "made");
    await this.publisher.verifyOriginal(noted);
    await this.publisher.verifyReviewed(doc, reviewedFiles);
    const page = found ?? (await this.client.createPage(old.spaceId, old.parentId, { title: replacement.temporary, body: placeholder(marker) }, old.parentId === null));
    this.publisher.assertOriginalPage(page, replacement.to || page.id);
    if (page.authorId !== this.person.accountId) throw new PublishError("cannot-replace", otherAuthor(page), page.url);
    if (page.id === old.id || (found ? !(await isOurCopy(this.client, page, before)) : page.version !== 1)) throw new PublishError("cannot-replace", editedText(page), page.url);
    // Until Galley gives it one, a page only has the classification of its space. Any other was chosen by somebody.
    const level = (known && before?.level) || (await this.client.defaultClassification(old.spaceId))?.id;
    const verified = { ...replacement, to: page.id, confirmed: page.version, pending: undefined, ...(level ? { level } : {}) };
    return { page, link: await this.swap(doc.path, noted, { ...noted, replacement: verified }) };
  }

  /** Never writes over what another Galley, or the reader, changed about this doc in between. */
  private async swap(path: string, seen: PageLink, next: PageLink, originals?: Originals): Promise<PageLink> {
    const link = await this.links.swap(path, seen, next, originals);
    if (!link) throw new PublishError("cannot-replace", MOVED);
    return link;
  }

  /** Before anything else goes to the new page. */
  private async giveLevel(path: string, link: PageLink, newId: string, access: Access, belongings: Belongings | null): Promise<PageLink> {
    if (belongings?.level) await this.publisher.verifyOriginal(link);
    await access.classify(newId, link.replacement?.level);
    if (!link.replacement || !belongings?.level || link.replacement.level === belongings.level.id) return link;
    return this.swap(path, link, { ...link, replacement: { ...link.replacement, level: belongings.level.id } });
  }

  private async bringAdded(path: string, link: PageLink, old: Page, fresh: Page, access: Access, added: Attachment[]): Promise<PageLink> {
    const { copies } = await copyFiles(this.client, old.id, fresh.id, added, () => this.ready(access, fresh.id));
    if (!link.replacement) return link;
    const others = (link.replacement.copied ?? []).filter(({ id }) => !added.some((file) => file.id === id));
    return this.swap(path, link, { ...link, replacement: { ...link.replacement, copied: [...others, ...added], copies: [...(link.replacement.copies ?? []), ...copies] } });
  }

  private async ready(access: Access, pageId: string): Promise<void> {
    await access.assertSame(pageId, "ready");
    await this.publisher.original?.verify();
  }

  private async assertCopies(pageId: string, replacement: Replacement | undefined): Promise<void> {
    if (!replacement?.copied?.length) return;
    const files = changedCopies(replacement.copied, replacement.copies ?? [], await this.client.allAttachments(pageId));
    if (files.length) throw new PublishError("cannot-replace", `These files changed or disappeared from the new page: ${namesOf(files)}.`);
  }

  private async assertTitle(title: string, old: Page | null, fresh: Page): Promise<void> {
    const reason = await titleConflict(this.client, title, old, fresh);
    if (reason) throw new PublishError("cannot-replace", reason, fresh.url);
  }

  /** Files and comments do not change the version of a page, so `trashPage` cannot notice them. */
  private async assertNothingNew(oldId: string, copied: Attachment[], comments: string[]): Promise<void> {
    const now = await commentsOf(this.client, oldId);
    if (now.some((comment) => !comments.includes(comment))) throw new PublishError("cannot-replace", "Somebody wrote a comment on the old page meanwhile, and the new page would not have it.");
    const files = changedSince(copied, await this.client.allAttachments(oldId));
    if (files.length) throw new PublishError("cannot-replace", `These files on the old page came or changed after they were copied: ${namesOf(files)}.`);
  }

  /** Puts everything on the new page, checks that it arrived, and only then makes it the page of the doc. */
  private async fill({ doc, link: before, old, draft, page, belongings, access, pictures, reviewedFiles }: Filling): Promise<PageLink> {
    const check = (): Promise<void> => this.ready(access, page.id);
    const classified = await this.giveLevel(doc.path, before, page.id, access, belongings);
    // Only its place among the others, and only while it is empty: a move by somebody else must not be undone after that.
    // Never "after" a page at the top of a space: Atlassian warns that those get lost.
    if (old.parentId && page.version === 1 && (await this.client.allAttachments(page.id)).length === 0) {
      await check();
      await this.client.movePage(page.id, old.id, "after");
    }
    const copied = await copyFiles(this.client, old.id, page.id, belongings.files, check);
    const move: Move = { from: old, to: page, ...copied };
    const notes: Note[] = [];
    await this.publisher.verifyReviewed(doc, reviewedFiles);
    const finished = await this.publisher.finish(draft, page.id, pictures, notes, `new-${old.version}-`, check, reviewedFiles);
    const lacking = notes.find(({ message }) => /was not uploaded|did not list/.test(message));
    if (lacking) throw new PublishError("cannot-replace", lacking.message, page.url);
    const blocks = moveBlocks(finished.originals.blocks, move);
    const content = blocks.length ? blocks.flatMap(({ nodes }) => nodes) : moveNodes(finished.content, move);
    const own = new Set((await this.client.allAttachments(page.id)).map(({ fileId }) => fileId));
    if (filesIn(content).some((file) => !own.has(file))) throw new PublishError("cannot-replace", "A picture did not arrive on the new page.", page.url);

    const { link, written } = await this.write(doc.path, classified, page, { title: page.title, body: JSON.stringify({ type: "doc", version: 1, content }) }, check);
    const { page: read, body } = await this.client.body(page.id);
    this.publisher.assertOriginalPage(read, page.id);
    if (read.authorId !== this.person.accountId) throw new PublishError("cannot-replace", otherAuthor(read), read.url);
    if (read.id !== page.id || read.version !== written.version) throw new PublishError("cannot-replace", editedText(read), read.url);
    const arrived = (body as AdfNode | null)?.content ?? [];
    const isSame = saysTheSame(content, arrived, (href) => href) && JSON.stringify(filesIn(content)) === JSON.stringify(filesIn(arrived));
    if (!isSame) throw new PublishError("cannot-replace", "What Confluence shows on the new page is not the same as what was sent.", page.url);
    await this.copyRest(doc.path, link, belongings, move, check);
    await Promise.all([check(), this.assertNothingNew(old.id, belongings.files, belongings.comments)]);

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
      former: formerPages(link.former ?? [], move),
      replacement: { from: old.id, fromUrl: old.url, version: old.version, to: page.id, temporary: page.title, title: draft.title, docTitle: doc.title, copied: belongings.files, copies: copied.copies, ...(link.replacement?.level ? { level: link.replacement.level } : {}) },
    };
    return this.swap(doc.path, link, next, originals);
  }

  /** An uncertain write can only be retried if the copy has the exact body we sent. */
  private async write(path: string, before: PageLink, page: Page, input: { title: string; body: string }, check: () => Promise<void>): Promise<{ link: PageLink; written: Page }> {
    await check();
    const replacement = before.replacement!;
    const pending = { version: page.version + 1, bodyHash: hashText(input.body) };
    const link = await this.swap(path, before, { ...before, replacement: { ...replacement, pending } });
    try {
      // Confluence refuses it when somebody edited the page since it was read.
      await this.publisher.verifyOriginal(link);
      const written = await this.client.updatePage(page, input);
      this.publisher.assertOriginalPage(written, page.id);
      if (written.id !== page.id || written.version !== pending.version) throw new PublishError("cannot-replace", editedText(written), written.url);
      const confirmed = await this.swap(path, link, { ...before, replacement: { ...replacement, confirmed: written.version } });
      return { link: confirmed, written };
    } catch (error: unknown) {
      if (error instanceof ConfluenceError && error.status < 500) await this.swap(path, link, before);
      throw error;
    }
  }

  /** What Confluence does not take is noted, so the next plan can say that it is lost. */
  private async copyRest(path: string, link: PageLink, belongings: Belongings, move: Move, check: () => Promise<void>): Promise<void> {
    const { replacement } = link;
    const refused = replacement?.refused ?? [];
    try {
      await copyBelongings(this.client, belongings, move, refused, check);
    } catch (error: unknown) {
      if (error instanceof RefusedError && replacement) await this.swap(path, link, { ...link, replacement: { ...replacement, refused: [...refused, error.what] } });
      throw error;
    }
  }

  /** Whoever may not see the pages above cannot see these either, so the rule counts for each of them. */
  private async moveChildren(children: Prepared["children"], from: string, to: string, access: Access, done: string[]): Promise<void> {
    let moved = 0;
    try {
      for (const child of children) {
        await this.ready(access, to);
        await this.moveChild(child, from, to);
        moved += 1;
      }
    } finally {
      if (moved) done.push(`Moved ${moved} ${moved === 1 ? "page" : "pages"} under it.`);
    }
  }

  private async moveChild({ id, title }: { id: string; title: string }, from: string, to: string): Promise<void> {
    if ((await this.client.page(id))?.parentId !== from) throw new PublishError("cannot-replace", `Somebody moved "${title}" away from the old page meanwhile.`);
    await this.client.movePage(id, to);
    if ((await this.client.page(id))?.parentId !== to) throw new PublishError("cannot-replace", `"${title}" did not move under the new page.`);
  }

  /** Null while another page still has the title. */
  private async giveTitle(path: string, link: PageLink, fresh: Page, wanted: string): Promise<Page | null> {
    const { replacement, ...rest } = link;
    if (!replacement) return fresh;
    let page = fresh;
    const originals = await this.links.originals(link);
    if (fresh.title === replacement.temporary) {
      const holder = await this.client.pageByTitle(fresh.spaceId, wanted);
      if (holder && holder.id !== fresh.id) return null;
      const { page: current, body } = await this.client.body(fresh.id);
      this.publisher.assertOriginalPage(current, link.pageId);
      if (current.authorId !== this.person.accountId) throw new PublishError("cannot-replace", otherAuthor(current), current.url);
      if (this.publisher.original && (current.title !== fresh.title || current.version !== fresh.version)) {
        throw new PublishError("cannot-replace", current.title !== fresh.title ? NEW_TITLE : "Someone edited the new page. Check it before continuing.", current.url);
      }
      await this.publisher.verifyOriginal(link);
      page = await this.client.updatePage(current, { title: wanted, body: JSON.stringify(body) });
      this.publisher.assertOriginalPage(page, link.pageId);
      if (this.publisher.original && (page.authorId !== this.person.accountId || page.title !== wanted || page.version !== current.version + 1)) {
        throw new PublishError("cannot-replace", "Confluence did not confirm the new page and title. Check the page and try again.");
      }
      // An edit made in Confluence meanwhile must still be noticed.
      if (current.version === link.version) rest.version = page.version;
    } else if (this.publisher.original) {
      if (fresh.title !== wanted) throw new PublishError("cannot-replace", NEW_TITLE, fresh.url);
      await this.publisher.verifyOriginal(link);
    }
    if (rest.source) rest.source = { ...rest.source, title: page.title };
    const title = originals && originals.title.page === replacement.temporary ? { ...originals.title, page: page.title } : originals?.title;
    await this.swap(path, link, { ...rest, url: page.url, replacement: undefined }, originals && title ? { ...originals, title } : undefined);
    return page;
  }
}
