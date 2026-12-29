import { hashText } from "../core/parse.js";
import { commentsOf } from "./belongings.js";
import { type ConfluenceClient, ConfluenceError, type Page, type Person } from "./client.js";
import type { PageLink, PageLinks, Replacement } from "./links.js";
import { PublishError, type Publisher } from "./publish.js";
import { isOurCopy } from "./replace-copy.js";

export interface CancelPlan {
  /** Send it back to do exactly this. */
  approval: string;
  path: string;
  /** The half-made page. Both are empty when there is none any more, so Galley only has to forget about it. */
  copyTitle: string;
  copyUrl: string;
  /** The page that stays the page of the doc. */
  url: string;
  /** Why it cannot be done. Empty when it can. */
  blocked: string;
}
export interface CancelResult {
  path: string;
  /** True when the copy is gone, and the doc is as it was before. */
  isCancelled: boolean;
  /** Why the copy is still there. Null when nothing went wrong. */
  failed: string | null;
  url: string;
}
interface Prepared {
  plan: CancelPlan;
  link: PageLink;
  copy: Page | null;
  contributions: string;
}

/** Takes back a replacement that stopped halfway, as long as the doc still has its old page. */
export class ReplaceCanceller {
  constructor(
    private readonly client: ConfluenceClient,
    private readonly person: Person,
    private readonly site: string,
    private readonly links: PageLinks,
    private readonly publisher: Publisher,
  ) {}

  async plan(path: string): Promise<CancelPlan> {
    return (await this.prepare(path)).plan;
  }

  async apply(path: string, approval: string): Promise<CancelResult> {
    const release = await this.links.claim(path);
    if (!release) throw new PublishError("busy", "This page is being replaced or published right now.");
    try {
      const { plan, link, copy, contributions } = await this.prepare(path);
      if (plan.approval !== approval) throw new PublishError("plan-changed", "Something changed after you saw the plan. Look at the new one, then try again.", plan.url);
      if (plan.blocked) throw new PublishError("cannot-cancel", plan.blocked, plan.copyUrl);
      await this.publisher.verifyOriginal(link);
      const result = { path, url: plan.url };
      try {
        if (copy) {
          const checkRemaining = this.publisher.original ? async () => {
            this.publisher.assertOriginalPage(await this.client.page(link.pageId), link.pageId);
          } : undefined;
          const beforeDelete = async (): Promise<void> => {
            if ((await this.contributions(copy.id)) !== contributions) throw new PublishError("plan-changed", "Files or comments changed on the copy. Check it again before dropping it.", copy.url);
            await this.publisher.verifyOriginal(link);
          };
          await this.client.trashPage(copy, new Set(), { beforeDelete, checkRemaining });
        }
      } catch (error: unknown) {
        if (!(error instanceof ConfluenceError)) throw error;
        return { ...result, isCancelled: false, failed: `${error.message} The old page is whole, and the half-made one may still be there. Try again.` };
      }
      if (await this.links.swap(path, link, { ...link, replacement: undefined })) return { ...result, isCancelled: true, failed: null };
      return { ...result, isCancelled: false, failed: "The half-made page is gone, but the doc was moved or published meanwhile. Try again, so Galley forgets about that page." };
    } finally {
      await release();
    }
  }

  private async prepare(path: string): Promise<Prepared> {
    await this.publisher.maySend(path);
    const link = (await this.links.all())[path];
    this.publisher.assertOriginalLink(link);
    const replacement = link?.replacement;
    if (!link || !replacement) throw new PublishError("cannot-cancel", "The page of this doc is not being replaced, so there is nothing to drop.");
    if (link.site !== this.site) throw new PublishError("wrong-site", `Its page is on ${link.site}, but you are connected to ${this.site}.`, link.url);
    if (link.pageId !== replacement.from) throw new PublishError("cannot-cancel", "The new page is complete and is the page of this doc now. Continue instead.", link.url);
    if (this.publisher.original) this.publisher.assertOriginalPage(await this.client.page(link.pageId), link.pageId);
    const copy = replacement.to ? await this.client.page(replacement.to) : await this.client.pageByTitle(link.spaceId, replacement.temporary);
    if (copy) this.publisher.assertOriginalPage(copy, replacement.to || copy.id);
    const plan = { path, copyTitle: copy?.title ?? "", copyUrl: copy?.url ?? "", url: link.url, blocked: copy ? await this.whyNot(copy, replacement) : "" };
    const contributions = copy && !plan.blocked ? await this.contributions(copy.id) : "";
    const facts = ["cancel", plan, copy?.id, copy?.version, contributions];
    if (this.publisher.original) facts.push(await this.publisher.originalReview());
    const approval = hashText(JSON.stringify(facts));
    return { plan: { approval, ...plan }, link, copy, contributions };
  }

  /** Only a page that Galley made for this, and that nobody has used since. */
  private async whyNot(copy: Page, replacement: Replacement): Promise<string> {
    const byHand = `Look at it, and delete it yourself if you don't need it: ${copy.url}`;
    if (copy.id === replacement.from || copy.title !== replacement.temporary) return `The new page has another title now, so somebody may be using it. ${byHand}`;
    const reason = await this.client.whyNotDelete(copy);
    if (reason) return `${reason} ${byHand} Then cancel again.`;
    if ((await this.client.contributors(copy.id)).some((id) => id !== this.person.accountId)) return `Somebody else worked on the new page. ${byHand}`;
    if (!(await isOurCopy(this.client, copy, replacement))) {
      return replacement.to ? `Somebody edited the new page. ${byHand}` : `Galley is not sure that it made this page. ${byHand}`;
    }
    const under = await this.client.children("pages", copy.id);
    return under.length ? `These are under the new page now: ${under.map(({ title }) => title).join(", ")}. Move them away first.` : "";
  }

  /** A file or comment can change without a new page version. */
  private async contributions(id: string): Promise<string> {
    const [files, comments] = await Promise.all([this.client.allAttachments(id), commentsOf(this.client, id)]);
    return hashText(JSON.stringify([files.sort((a, b) => a.id.localeCompare(b.id)), comments]));
  }
}
