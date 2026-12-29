import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { desktopEnvironment } from "../confluence/environment.js";
import { escapeHtml } from "../core/html.js";

export interface Launcher {
  file: string;
  remove(): void;
}

/** Other accounts can read the arguments of every process. The browser is given a private file that leads to the link instead. */
export async function writeLauncher(link: string, parent = tmpdir()): Promise<Launcher> {
  const folder = await mkdtemp(join(parent, "galley-open-"));
  const file = join(folder, "open.html");
  const page = `<!doctype html><meta charset="utf-8"><title>Galley</title><meta http-equiv="refresh" content="0;url=${escapeHtml(link)}">`;
  await writeFile(file, page, { mode: 0o600 });
  return { file, remove: () => rmSync(folder, { recursive: true, force: true }) };
}

export function openBrowser(file: string): void {
  const [command, args] =
    process.platform === "darwin" ? ["open", [file]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", file]] : ["xdg-open", [file]];
  // The private file is also available by hand on machines without a browser.
  const child = spawn(command as string, args as string[], { stdio: "ignore", detached: true, env: desktopEnvironment() });
  child.once("error", () => process.stderr.write("galley: Could not open the browser. Open the private launcher file by hand.\n"));
  child.unref();
}
