import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type Credentials, parseSite } from "./client.js";
import { configFolder } from "./config-folder.js";
import { deleteToken, readToken, saveToken } from "./keychain.js";

export interface Account {
  site: string;
  email: string;
}

function accountFile(): string {
  return join(configFolder(), "confluence.json");
}

export class SettingsError extends Error {}

/** Checks what was typed before anything is sent anywhere. */
export function parseCredentials(site: string, email: string, token: string): Credentials {
  const host = parseSite(site);
  if (host === null) throw new SettingsError("Use your Confluence Cloud address, like acme.atlassian.net.");
  if (!/^[^\s@:"\\]+@[^\s@:"\\]+$/.test(email.trim())) throw new SettingsError("Use the email address you sign in to Confluence with.");
  if (!/^[\w=.+/:-]{8,}$/.test(token.trim())) throw new SettingsError("That does not look like an API token. Copy it again.");
  return { site: host, email: email.trim(), token: token.trim() };
}

/** The first is the one connected last. Older versions of Galley read that one, and knew no others. */
interface AccountFile extends Account {
  others?: Account[];
}

function toAccount(value: unknown): Account | null {
  const { site, email } = (typeof value === "object" && value !== null ? value : {}) as Partial<Account>;
  const host = typeof site === "string" ? parseSite(site) : null;
  return host && typeof email === "string" ? { site: host, email } : null;
}

async function readAccounts(): Promise<Account[]> {
  try {
    const data = JSON.parse(await readFile(accountFile(), "utf8")) as Partial<AccountFile> | null;
    const others = Array.isArray(data?.others) ? data.others : [];
    return [data, ...others].map(toAccount).filter((account) => account !== null);
  } catch (error: unknown) {
    if (error instanceof SyntaxError || (error instanceof Error && "code" in error && error.code === "ENOENT")) return [];
    throw error;
  }
}

async function writeAccounts([latest, ...others]: Account[]): Promise<void> {
  if (!latest) return rm(accountFile(), { force: true });
  const data: AccountFile = { ...latest, ...(others.length ? { others } : {}) };
  await mkdir(dirname(accountFile()), { recursive: true });
  const temporary = join(dirname(accountFile()), `.confluence-${randomUUID()}.tmp`);
  await writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, accountFile());
}

function fromEnvironment(): Credentials | null {
  const { GALLEY_CONFLUENCE_SITE: site, GALLEY_CONFLUENCE_EMAIL: email, GALLEY_CONFLUENCE_TOKEN: token } = process.env;
  return site && email && token ? parseCredentials(site, email, token) : null;
}

/** One for each connected site, the one connected last first. Environment variables win, so CI and other systems need no Keychain. */
export async function listAccounts(): Promise<Account[]> {
  const set = fromEnvironment();
  if (set) return [{ site: set.site, email: set.email }];
  return process.platform === "darwin" ? readAccounts() : [];
}

/** The login for this site, and never one for another. Null when it is not connected. */
export async function loadCredentials(site: string): Promise<Credentials | null> {
  const set = fromEnvironment();
  if (set) return set.site === site ? set : null;
  const account = (await listAccounts()).find((candidate) => candidate.site === site);
  const token = account ? await readToken(account) : null;
  return account && token ? { ...account, token } : null;
}

/** Keeps the accounts of other sites. A site has one account, so a new one replaces it. */
export async function saveCredentials({ site, email, token }: Credentials): Promise<void> {
  if (process.platform !== "darwin") {
    throw new SettingsError(
      "Saving the token uses the macOS Keychain. Here, set GALLEY_CONFLUENCE_SITE, GALLEY_CONFLUENCE_EMAIL and GALLEY_CONFLUENCE_TOKEN, then restart Galley.",
    );
  }
  if (!(await saveToken({ site, email }, token))) throw new SettingsError("The Keychain did not save the token. Unlock it and try again.");
  const accounts = await readAccounts();
  for (const old of accounts) if (old.site === site && old.email !== email) await removeToken(old);
  await writeAccounts([{ site, email }, ...accounts.filter((account) => account.site !== site)]);
}

async function removeToken(account: Account): Promise<void> {
  if (!(await deleteToken(account))) {
    throw new SettingsError('The Keychain did not delete the token. Open Keychain Access and delete "galley-confluence".');
  }
}

/** Disconnects one site and says which. Without a name that only works when there is just one, so it never removes the wrong one. */
export async function forgetCredentials(site: string | null): Promise<Account | null> {
  if (process.env["GALLEY_CONFLUENCE_TOKEN"]) {
    throw new SettingsError("The token comes from GALLEY_CONFLUENCE_TOKEN. Remove it there and restart Galley.");
  }
  const accounts = await readAccounts();
  if (site === null && accounts.length > 1) {
    throw new SettingsError(`You are connected to ${accounts.map((account) => account.site).join(" and ")}. Say which one to disconnect.`);
  }
  const account = site === null ? accounts[0] : accounts.find((candidate) => candidate.site === site);
  if (!account) return null;
  await removeToken(account);
  await writeAccounts(accounts.filter((other) => other !== account));
  return account;
}
