import type { DocStore } from "../server/store.js";
import { ConfluenceClient, type Credentials, parseSite } from "./client.js";
import { findParent, PageLinks } from "./links.js";
import type { Session } from "./mirror.js";
import { mirrorAbove } from "./mirrors.js";
import type { Pace } from "./pace.js";
import { PublishError } from "./publish.js";
import { listAccounts, loadCredentials } from "./settings.js";

/** The saved login for exactly this site. Null when nothing is connected at all. */
export async function credentialsOn(site: string): Promise<Credentials | null> {
  const credentials = await loadCredentials(site);
  if (credentials && credentials.site === site) return credentials;
  const others = (await listAccounts()).map((account) => account.site).filter((other) => other !== site);
  if (others.length === 0) return null;
  throw new PublishError("wrong-site", `This belongs to ${site}, but you are connected to ${others.join(" and ")}. Connect ${site} too. The others stay connected.`);
}

export async function openSessionOn(site: string, pace: Pace | null = null): Promise<Session | null> {
  const credentials = await credentialsOn(site);
  return credentials && { ...(await ConfluenceClient.connect(credentials, pace)), site };
}

/** The site a page or space address is on. Null for a page number. */
export function siteOfAddress(address: string): string | null {
  return /^\s*https:\/\//i.test(address) ? parseSite(address) : null;
}

/** The site the docs in this folder belong to: the one it copies, or else the only one its pages are on. */
export async function siteOfFolder(root: string): Promise<string | null> {
  const mirror = await mirrorAbove(root);
  if (mirror) return mirror.record.site;
  const sites = new Set(Object.entries(await new PageLinks(root).all()).flatMap(([path, { site }]) => (path.startsWith(".galley/") ? [] : [site])));
  return sites.size === 1 ? ([...sites][0] ?? null) : null;
}

/** The site this doc goes to: that of the copy it is in, of its own page, or of the page above it. */
export async function siteOfDoc(store: DocStore, path: string): Promise<string | null> {
  const mirror = await mirrorAbove(await store.locate(path));
  if (mirror) return mirror.record.site;
  const links = await new PageLinks(store.root).all();
  return (links[path] ?? findParent(path, links)?.link)?.site ?? siteOfFolder(store.root);
}
