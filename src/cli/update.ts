import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { desktopEnvironment } from "../confluence/environment.js";
import { VERSION } from "../server/server.js";
import { quote } from "./confluence.js";
import { print, printJson } from "./output.js";
import { UsageError } from "./usage.js";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const RELEASES = "https://github.com/cyruspastelero/galley/releases";
const TIMEOUT_MS = 15_000;

/** GitHub answers with the address of the newest release. Its tag becomes part of a command, so it must be a plain version. */
async function latestVersion(): Promise<string> {
  const response = await fetch(`${RELEASES}/latest`, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => {
    throw new UsageError("Could not reach GitHub to look for a newer Galley. Check your connection and try again.", "failed");
  });
  const address = response.headers.get("location") ?? "";
  const version = address.startsWith(`${RELEASES}/tag/v`) ? address.slice(`${RELEASES}/tag/v`.length) : "";
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new UsageError(`GitHub did not say which Galley is the newest. See ${RELEASES}`, "failed");
  return version;
}

function isNewer(version: string, than: string): boolean {
  return version.localeCompare(than, "en", { numeric: true }) > 0;
}

/**
 * What npm prints, or null when it fails. On Windows npm is a script, which only a shell can start, and that shell looks in
 * the current folder first. So it starts beside Node: a docs folder from somebody else could hold its own "npm".
 */
function npm(args: string[], stderr: "ignore" | "inherit"): Promise<string | null> {
  return new Promise((done) => {
    const child = spawn("npm", args, {
      cwd: dirname(process.execPath), stdio: ["ignore", "pipe", stderr], env: desktopEnvironment(), shell: process.platform === "win32",
    });
    let out = "";
    child.stdout!.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.once("error", () => done(null));
    child.once("close", (code) => done(code === 0 ? out.trim() : null));
  });
}

/** `folder` is the package that is running. Only a copy that npm installed for the whole computer is replaced. */
export async function update(isJson: boolean, folder = PACKAGE): Promise<void> {
  const root = await realpath(folder);
  if (existsSync(join(root, ".git"))) {
    throw new UsageError(`This Galley runs from source in ${root}. To update it, run: cd ${quote(root)} && git pull && pnpm install --frozen-lockfile && pnpm build`);
  }
  const version = await latestVersion();
  if (!isNewer(version, VERSION)) {
    if (isJson) printJson({ updated: false, from: VERSION, version: VERSION });
    else print(`Galley ${VERSION} is the newest version.`);
    return;
  }
  const download = `${RELEASES}/download/v${version}/galley-docs-${version}.tgz`;
  const next = `npm install -g ${download}`;
  const shared = await npm(["root", "-g"], "ignore");
  const installed = shared && (await realpath(join(shared, "galley-docs")).catch(() => null));
  if (installed !== root) {
    throw new UsageError(`Galley ${version} is out, but this copy in ${root} was not installed with this computer's "npm install -g". Update it the way you installed it, from ${download}`);
  }
  if (!isJson) print(`Updating Galley from ${VERSION} to ${version}…`);
  const isDone = (await npm(["install", "-g", "--no-audit", "--no-fund", download], "inherit")) !== null;
  if (!isDone) throw new UsageError(`npm could not install Galley ${version}.`, "failed", next);
  const { version: now } = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { version?: unknown };
  if (now !== version) throw new UsageError(`npm finished, but Galley ${version} is not in ${root}.`, "failed", next);
  if (isJson) return printJson({ updated: true, from: VERSION, version });
  print(`Updated Galley from ${VERSION} to ${version}.\nIf Galley is open, save your edits and restart it.`);
}
