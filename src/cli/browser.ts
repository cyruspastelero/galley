import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { escapeHtml } from "../core/html.js";

const LAUNCHER_LIFETIME_MS = 60_000;

export interface Launcher {
  file: string;
  remove(): void;
}

/** Other accounts can read the arguments of every process. The browser is given a private file that leads to the link instead. */
export async function writeLauncher(link: string): Promise<Launcher> {
  const folder = await mkdtemp(join(tmpdir(), "galley-open-"));
  const file = join(folder, "open.html");
  const page = `<!doctype html><meta charset="utf-8"><title>Galley</title><meta http-equiv="refresh" content="0;url=${escapeHtml(link)}">`;
  await writeFile(file, page, { mode: 0o600 });
  return { file, remove: () => rmSync(folder, { recursive: true, force: true }) };
}

export async function openBrowser(link: string): Promise<void> {
  const { file, remove } = await writeLauncher(link);
  process.once("exit", remove);
  setTimeout(remove, LAUNCHER_LIFETIME_MS).unref();
  const [command, args] =
    process.platform === "darwin" ? ["open", [file]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", file]] : ["xdg-open", [file]];
  // The link is already printed, so a machine without a browser is not an error.
  spawn(command as string, args as string[], { stdio: "ignore", detached: true }).on("error", () => undefined).unref();
}
