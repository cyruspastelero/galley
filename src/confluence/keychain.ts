import { spawn } from "node:child_process";
import { desktopEnvironment } from "./environment.js";
import type { Account } from "./settings.js";

/** The only place that touches the macOS Keychain. Tests replace this whole file. */
const SERVICE = "galley-confluence";
/** What `security` answers when there is no such entry. */
const NOT_FOUND = 44;

const nameOf = ({ email, site }: Account): string => `${email}@${site}`;

function security(args: string[], input = ""): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/security", args, { stdio: ["pipe", "pipe", "ignore"], env: desktopEnvironment() });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, output }));
    child.stdin.end(input);
  });
}

export async function readToken(account: Account): Promise<string | null> {
  const { code, output } = await security(["find-generic-password", "-s", SERVICE, "-a", nameOf(account), "-w"]);
  return code === 0 && output.trim() ? output.trim() : null;
}

/** False when the Keychain refused. */
export async function saveToken(account: Account, token: string): Promise<boolean> {
  // Sent on stdin, because command arguments are visible to every process on the machine.
  return (await security(["-i"], `add-generic-password -U -s "${SERVICE}" -a "${nameOf(account)}" -w "${token}"\n`)).code === 0;
}

/** False when it may still be there. */
export async function deleteToken(account: Account): Promise<boolean> {
  const { code } = await security(["delete-generic-password", "-s", SERVICE, "-a", nameOf(account)]);
  return code === 0 || code === NOT_FOUND;
}
