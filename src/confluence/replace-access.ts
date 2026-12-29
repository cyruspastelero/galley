import { type ClassificationLevel, type ConfluenceClient, ConfluenceError, type Page } from "./client.js";
import { PublishError } from "./publish.js";
import { otherAuthor } from "./replace-copy.js";

/** "made" while the new page still has to get its classification. */
export type Stage = "made" | "ready";

const GONE = "Galley cannot find it in Confluence any more. Restore it from the trash of the space, then run this again:";

/** `copy` is the new page. One with a second version has the text already. */
function closedText(what: string, copy: Page | null): string {
  return copy && copy.version > 1
    ? `${what} The new one has the text already, and everyone in the space may be able to read it: ${copy.url}. Lift the limit on the old page (then run this again), or limit the new page too and delete the old one yourself.`
    : `${what} A new page would be open to everyone in the space. Lift that limit in Confluence first, or keep the page.`;
}

/** Confluence does not say which level is stricter, so Galley only changes one that it knows nobody chose. */
export function levelConflict(old: ClassificationLevel | null, there: ClassificationLevel | null, ours: string | undefined): string {
  if (!old || !there || there.id === old.id || there.id === ours) return "";
  return `The new page has the classification "${there.name}", and the old one has "${old.name}". Galley cannot tell which one is stricter. Give both pages the same one in Confluence, then run this again.`;
}

/** What happens to the classification, in words. Empty when both pages have the same. */
export function levelChange(old: ClassificationLevel | null, there: ClassificationLevel | null): string {
  if (old && old.id !== there?.id) return `The new page gets the classification of the old one: "${old.name}".`;
  return !old && there ? `The new page keeps its classification "${there.name}". The old page has none.` : "";
}

/**
 * The one rule for everything that goes to the new page, and for deleting the old one: both have the same space and
 * parent, nobody is kept out of the old page or of a page above it, and the classification is the same. The new page is
 * then never more open than the old one. None of this changes the version of a page, so it is read again each time.
 */
export class Access {
  /** Both as they were in the plan. */
  constructor(
    private readonly client: ConfluenceClient,
    private readonly old: Page,
    private readonly level: ClassificationLevel | null,
    private readonly accountId: string,
  ) {}

  async assertSame(newId: string | null, stage: Stage): Promise<void> {
    const reason = await this.whyNot(newId, stage);
    if (reason) throw new PublishError("cannot-replace", reason, this.old.url);
  }

  /** Why nothing may go on. Empty when it may. */
  async whyNot(newId: string | null, stage: Stage): Promise<string> {
    const [now, copy] = await Promise.all([this.client.page(this.old.id), newId ? this.client.page(newId) : null]);
    if (!now) return `The old page is gone. ${GONE} ${this.old.url}`;
    if (newId && !copy) return `The new page is gone. ${GONE} page ${newId}`;
    if (copy && copy.authorId !== this.accountId) return otherAuthor(copy);
    const [state, above, level, newLevel] = await Promise.all([
      this.client.restrictionState(now.id),
      this.client.ancestors("page", now.id),
      this.client.classification(now.id),
      copy && stage === "ready" ? this.client.classification(copy.id) : null,
    ]);
    if (now.version !== this.old.version) return "Someone edited the old page while it was copied.";
    if (state !== "OPEN") return closedText("Only some people may see or edit this page.", copy);
    const limits = await Promise.all(above.map(({ type, id }) => this.limitOf(type, id)));
    const limit = limits.find((text) => text !== "");
    if (limit) return closedText(limit, copy);
    if (now.parentId !== this.old.parentId || now.spaceId !== this.old.spaceId || (above.at(-1)?.id ?? null) !== this.old.parentId) return "Someone moved the old page meanwhile.";
    if (copy && (copy.parentId !== now.parentId || copy.spaceId !== now.spaceId)) return `The old page and the new one are not in the same place, so other people may be able to see one of them. Move them under the same page in Confluence, then run this again: ${now.url} and ${copy.url}`;
    if (level?.id !== this.level?.id) return "Someone changed the classification of the old page meanwhile.";
    if (stage === "ready" && level && newLevel?.id !== level.id) return "Someone changed the classification of the new page meanwhile.";
    return "";
  }

  /** Who may see something also counts for the pages under it. Who may edit it does not. */
  private async limitOf(type: string, id: string): Promise<string> {
    // Confluence has no such question for a link in the page tree.
    if (type === "embed") return "A link is above this page in the page tree, and Confluence does not say who may see what is under it.";
    try {
      const state = await this.client.restrictionState(id, type);
      return state === "OPEN" || state === "EDIT_RESTRICTED" ? "" : "Only some people may see a page above this one, and that counts for this page too.";
    } catch (error: unknown) {
      if (!(error instanceof ConfluenceError) || ![403, 404].includes(error.status)) throw error;
      return "There is something above this page that you may not see, so Galley cannot tell who may see this page.";
    }
  }

  /** Gives the new page the classification of the old one. `ours` is the one it has from Galley, or from the space. */
  async classify(newId: string, ours: string | undefined): Promise<void> {
    if (!this.level) return;
    await this.assertSame(newId, "made");
    const there = await this.client.classification(newId);
    if (there?.id === this.level.id) return;
    const conflict = levelConflict(this.level, there, ours);
    if (conflict) throw new PublishError("cannot-replace", conflict);
    try {
      await this.client.classify(newId, this.level.id);
    } catch (error: unknown) {
      if (!(error instanceof ConfluenceError)) throw error;
      throw new ConfluenceError(error.status, `The new page could not get the classification "${this.level.name}". ${error.message}`);
    }
    if ((await this.client.classification(newId))?.id !== this.level.id) throw new PublishError("cannot-replace", `The new page did not get the classification "${this.level.name}".`);
  }
}
