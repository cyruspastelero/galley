import { type Account, ConfluenceError } from "./client.js";
import type { PageLink } from "./links.js";
import type { Session } from "./mirror.js";
import { Pace, type Waiting } from "./pace.js";
import { PublishError } from "./publish.js";
import { inChunks } from "./push.js";
import { openSessionOn } from "./sessions.js";

export interface Listed {
  accountId: string;
  name: string;
  isApp: boolean;
}
/** Everybody but the connected person, or why Confluence did not say. */
export type Authors = { people: Listed[] } | { reason: string };

const SAY_EVERY = 50;
/** So many failures one after the other mean that Confluence is away, not that these pages are special. */
const FAILURES_IN_A_ROW = 12;

export const pageKey = ({ site, pageId }: Pick<PageLink, "site" | "pageId">): string => `${site}/${pageId}`;

/** Asks who is listed on each page, with the account of its own site. Only reads. The answers are by `pageKey`. */
export async function readAuthors(links: readonly PageLink[], waiting: Waiting): Promise<Map<string, Authors>> {
  const pages = [...new Map(links.map((link) => [pageKey(link), link])).values()];
  const found = new Map<string, Authors>();
  const sites = [...new Set(pages.map(({ site }) => site))];
  const refused: unknown[] = [];
  if (pages.length) waiting.say(`Asking Confluence who is listed on ${pages.length} ${pages.length === 1 ? "page" : "pages"}.`);
  for (const site of sites) {
    const onSite = pages.filter((page) => page.site === site);
    const save = (page: PageLink, authors: Authors): void => {
      found.set(pageKey(page), authors);
      if (found.size % SAY_EVERY === 0) waiting.say(`${found.size} of ${pages.length} pages`);
    };
    try {
      const session = await openSessionOn(site, new Pace(waiting));
      if (!session) throw new PublishError("not-connected", "Connect to Confluence first.");
      await readSite(session, onSite, save);
    } catch (error: unknown) {
      refused.push(error);
      for (const page of onSite) save(page, { reason: reasonOf(error) });
    }
  }
  if (sites.length > 0 && refused.length === sites.length) throw refused[0];
  return found;
}

async function readSite({ client, person }: Session, pages: PageLink[], save: (page: PageLink, authors: Authors) => void): Promise<void> {
  const accounts = new Map<string, Promise<Account | null>>();
  const nameOf = async (accountId: string): Promise<Listed> => {
    if (!accounts.has(accountId)) accounts.set(accountId, client.account(accountId));
    try {
      const account = await accounts.get(accountId)!;
      return { accountId, name: account?.name ?? "Somebody whose name is hidden", isApp: account?.isApp ?? false };
    } catch (error: unknown) {
      if (!(error instanceof ConfluenceError)) throw error;
      return { accountId, name: "Somebody whose name could not be read", isApp: false }; // That somebody is listed matters more.
    }
  };
  let failures = 0;
  let last = "";
  await inChunks(pages, async (page) => {
    if (failures >= FAILURES_IN_A_ROW) return save(page, { reason: last });
    try {
      const others = (await client.contributors(page.pageId)).filter((id) => id !== person.accountId);
      failures = 0;
      save(page, { people: await Promise.all(others.map(nameOf)) });
    } catch (error: unknown) {
      last = reasonOf(error);
      // A page that is gone or closed to the reader says nothing about the others.
      failures = error instanceof ConfluenceError && [403, 404].includes(error.status) ? 0 : failures + 1;
      save(page, { reason: last });
    }
  });
}

/** Only what Galley words itself. Anything else is a mistake in Galley, and must not hide in a list. */
function reasonOf(error: unknown): string {
  if (error instanceof ConfluenceError || error instanceof PublishError) return error.message;
  throw error;
}
