import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type Credentials, parseSite } from "./client.js";
import { configFolder } from "./config-folder.js";

const SERVICE = "galley-confluence";

interface Account {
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

function security(args: string[], input = ""): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/security", args, { stdio: ["pipe", "pipe", "ignore"] });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, output }));
    child.stdin.end(input);
  });
}

async function readAccount(): Promise<Account | null> {
  try {
    const data = JSON.parse(await readFile(accountFile(), "utf8")) as Partial<Account>;
    const site = parseSite(String(data.site ?? ""));
    return site && typeof data.email === "string" ? { site, email: data.email } : null;
  } catch (error: unknown) {
    if (error instanceof SyntaxError || (error instanceof Error && "code" in error && error.code === "ENOENT")) return null;
    throw error;
  }
}

/** Environment variables win, so CI and other systems need no Keychain. Null when nothing is connected. */
export async function loadCredentials(): Promise<Credentials | null> {
  const { GALLEY_CONFLUENCE_SITE: site, GALLEY_CONFLUENCE_EMAIL: email, GALLEY_CONFLUENCE_TOKEN: token } = process.env;
  if (site && email && token) return parseCredentials(site, email, token);
  const account = process.platform === "darwin" ? await readAccount() : null;
  if (!account) return null;
  const found = await security(["find-generic-password", "-s", SERVICE, "-a", `${account.email}@${account.site}`, "-w"]);
  return found.code === 0 && found.output.trim() ? { ...account, token: found.output.trim() } : null;
}

export async function saveCredentials({ site, email, token }: Credentials): Promise<void> {
  if (process.platform !== "darwin") {
    throw new SettingsError(
      "Saving the token uses the macOS Keychain. Here, set GALLEY_CONFLUENCE_SITE, GALLEY_CONFLUENCE_EMAIL and GALLEY_CONFLUENCE_TOKEN, then restart Galley.",
    );
  }
  // Sent on stdin, because command arguments are visible to every process on the machine.
  const saved = await security(["-i"], `add-generic-password -U -s "${SERVICE}" -a "${email}@${site}" -w "${token}"\n`);
  if (saved.code !== 0) throw new SettingsError("The Keychain did not save the token. Unlock it and try again.");
  const previous = await readAccount();
  if (previous && (previous.site !== site || previous.email !== email)) await deleteToken(previous);
  await mkdir(dirname(accountFile()), { recursive: true });
  await writeFile(accountFile(), `${JSON.stringify({ site, email }, null, 2)}\n`, { mode: 0o600 });
}

/** What `security` answers when there is no such entry. */
const NOT_FOUND = 44;

async function deleteToken({ site, email }: Account): Promise<void> {
  const { code } = await security(["delete-generic-password", "-s", SERVICE, "-a", `${email}@${site}`]);
  if (code !== 0 && code !== NOT_FOUND) {
    throw new SettingsError(`The Keychain did not delete the token. Open Keychain Access and delete "${SERVICE}".`);
  }
}

export async function forgetCredentials(): Promise<void> {
  if (process.env["GALLEY_CONFLUENCE_TOKEN"]) {
    throw new SettingsError("The token comes from GALLEY_CONFLUENCE_TOKEN. Remove it there and restart Galley.");
  }
  const account = await readAccount();
  if (account) await deleteToken(account);
  await rm(accountFile(), { force: true });
}
