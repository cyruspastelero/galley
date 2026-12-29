import { type ClassificationLevel, type ConfluenceClient, ConfluenceError, type Page } from "./client.js";
import { PublishError } from "./publish.js";

const CLOSED = "Only some people may see or edit this page.";

/** `copyUrl` is the new page when it has the text already. */
export function closedText(copyUrl: string | null): string {
  return copyUrl
    ? `${CLOSED} The new one has the text already, and everyone in the space may be able to read it: ${copyUrl}. Lift the limit on the old page (then run this again), or limit the new page too and delete the old one yourself.`
    : `${CLOSED} A new page would be open to everyone in the space. Lift that limit in Confluence first, or keep the page.`;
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

/** Neither who may open a page nor its classification changes its version, so both are asked for again before each step. */
export class Access {
  /** `level` is the classification of the old page that the reader saw in the plan. */
  constructor(
    private readonly client: ConfluenceClient,
    private readonly old: Page,
    private readonly level: ClassificationLevel | null,
  ) {}

  /** Stops when the old page is not as open, as secret or in the same place as in the plan. */
  async assertSame(copyUrl: string | null): Promise<void> {
    const now = await this.client.page(this.old.id);
    if (now?.version !== this.old.version) throw new PublishError("edited-in-confluence", "Someone edited the old page while it was copied.", this.old.url);
    // The page above can limit who sees it, and Confluence does not list that here.
    if (now.parentId !== this.old.parentId) throw new PublishError("cannot-replace", "Someone moved the old page meanwhile.", this.old.url);
    if ((await this.client.classification(this.old.id))?.id !== this.level?.id) throw new PublishError("cannot-replace", "Someone changed the classification of the old page meanwhile.", this.old.url);
    if ((await this.client.restrictionState(this.old.id)) !== "OPEN") throw new PublishError("cannot-replace", closedText(copyUrl), this.old.url);
  }

  /** Gives the new page the classification of the old one. `ours` is the one it has from Galley, or from the space. */
  async classify(newId: string, ours: string | undefined): Promise<void> {
    if (!this.level) return;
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
