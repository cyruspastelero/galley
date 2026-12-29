import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rm, rmdir, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { configFolder } from "../confluence/config-folder.js";
import { withConfigLock } from "../confluence/moves-lock.js";
import { localId, localLink } from "../core/local-link.js";
import { writeWhole } from "../server/history-files.js";
import { startServer, workspaceId, type RunningServer } from "../server/server.js";
import { DocStore, isDocPath } from "../server/store.js";
import { openBrowser, writeLauncher } from "./browser.js";
import { quote } from "./confluence.js";
import { localPath } from "./locate.js";
import { print, printJson, printable } from "./output.js";
import { UsageError } from "./usage.js";

export const DEFAULT_PORT = 4517;
const PORT_ATTEMPTS = 20;
const SYNC_EVERY_MS = 5 * 60_000;
const directory = () => join(configFolder(), "running");
const recordFor = (root: string) => join(directory(), workspaceId(root) + ".json");
const hasCode = (error: unknown, code: string) => error instanceof Error && "code" in error && error.code === code;

/** Only discovery information. No key and no address supplied by a file or a document. */
interface Instance {
  pid: number;
  port: number;
  instance: string;
  launcher: string;
}

interface OpenFolder {
  root: string;
  origin: string;
  file: string;
}

function registered(value: unknown): value is Instance {
  if (typeof value !== "object" || !value) return false;
  const { pid, port, instance, launcher } = value as Partial<Instance>;
  return typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 && pid <= 0x7fffffff &&
    typeof port === "number" && Number.isInteger(port) && port > 0 && port <= 65535 &&
    typeof instance === "string" && /^[0-9a-f-]{36}$/.test(instance) &&
    typeof launcher === "string" && /^galley-open-[a-zA-Z0-9]{6}$/.test(launcher);
}

async function active({ pid, instance }: Instance, origin: string, root: string) {
  try {
    process.kill(pid, 0); // Check whether it still exists. No signal is sent.
    const response = await fetch(origin + "/?workspace=" + workspaceId(root), {
      method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(5000),
    });
    return response.status === 204 && response.headers.get("x-galley-instance") === instance;
  } catch (error: unknown) {
    if (hasCode(error, "ESRCH") || (error instanceof Error && hasCode(error.cause, "ECONNREFUSED"))) return false;
    // A busy app may not have answered in time. Never start a duplicate on that evidence.
    throw new UsageError("Could not check the running Galley app. Try again in a moment.");
  }
}

/** Look up the requested folder, then the nearest visible ancestor already serving it. The caller holds open.lock. */
async function running(folder: string): Promise<OpenFolder | null> {
  for (let root = folder; ; root = dirname(root)) {
    const record = recordFor(root);
    const text = await readFile(record, "utf8").catch((error: unknown) => {
      if (hasCode(error, "ENOENT")) return null;
      throw error;
    });
    if (text !== null) {
      const entry: unknown = JSON.parse(text);
      if (!registered(entry)) throw new UsageError(`Invalid Galley app record in ${record}.`);
      const origin = `http://127.0.0.1:${entry.port}`;
      const file = join(directory(), entry.launcher, "open.html");
      if (await active(entry, origin, root)) return { root, origin, file };
      // This instance died without cleaning up. Only remove its own launcher.
      await rm(record, { force: true });
      if (await lstat(dirname(file)).then((info) => info.isDirectory(), () => false)) {
        await rm(file, { force: true });
        await rmdir(dirname(file));
      }
    }
    if (dirname(root) === root || basename(root).startsWith(".") || basename(root) === "node_modules") return null;
  }
}

async function listen(root: string, port: number | null, instance: string): Promise<RunningServer> {
  const first = port ?? DEFAULT_PORT;
  const attempts = port === null ? PORT_ATTEMPTS : 1;
  for (let offset = 0; offset < attempts; offset++) {
    try {
      return await startServer(root, first + offset, { syncEveryMs: SYNC_EVERY_MS, instance });
    } catch (error: unknown) {
      if (!hasCode(error, "EADDRINUSE")) throw error;
    }
  }
  throw new UsageError(`Port ${first} is in use. Choose another with --port.`);
}

async function start(root: string, port: number | null): Promise<OpenFolder> {
  const instance = randomUUID();
  const server = await listen(root, port, instance);
  try {
    const launcher = await writeLauncher(server.link, directory());
    const entry: Instance = { pid: process.pid, port: Number(new URL(server.url).port), instance, launcher: basename(dirname(launcher.file)) };
    process.once("exit", launcher.remove);
    await writeWhole(recordFor(root), JSON.stringify(entry));
    const shutdown = async () => {
      await server.close();
      const record = recordFor(root);
      const current: unknown = JSON.parse(await readFile(record, "utf8"));
      if (registered(current) && current.instance === instance) await rm(record, { force: true });
    };
    const close = () => {
      process.off("SIGINT", close);
      process.off("SIGTERM", close);
      void withConfigLock("open", shutdown).then(() => process.exit(0), (error: unknown) => {
        process.stderr.write(`galley: could not close Galley: ${printable(String(error))}\n`);
        process.exit(1);
      });
    };
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
    return { root, origin: server.url, file: launcher.file };
  } catch (error: unknown) {
    await server.close();
    throw error;
  }
}

function pathIn(root: string, target: string, folder: boolean) {
  const path = relative(root, target).split(sep).join("/");
  return folder && path ? path + "/" : path;
}

export async function serve(folder: string, port: number | null, shouldOpen: boolean): Promise<void> {
  const root = await realpath(folder);
  if (!(await stat(root)).isDirectory()) throw new UsageError("Open a folder of Markdown docs, or use galley link for a document.");
  await withConfigLock("open", async () => {
    await mkdir(directory(), { recursive: true, mode: 0o700 });
    const existing = await running(root);
    const app = existing ?? await start(root, port);
    const url = localLink(workspaceId(app.root), pathIn(app.root, root, true), app.origin);
    print(`Galley is ${existing ? "already " : ""}open at ${url}\nDocs folder: ${app.root}`);
    print(`Private file for opening this browser: ${pathToFileURL(app.file).href}`);
    if (shouldOpen) openBrowser(app.file);
    if (!existing) print("Press Ctrl+C to stop.");
  });
}

export async function linkTo(target: string, isJson: boolean): Promise<void> {
  const absolute = resolve(localPath(target));
  const info = await stat(absolute);
  const folder = info.isDirectory();
  if (!folder && (!info.isFile() || !isDocPath(basename(absolute)))) throw new UsageError("Give galley link a Markdown doc or folder.");
  const parent = await realpath(folder ? absolute : dirname(absolute));
  const app = await withConfigLock("open", () => running(parent));
  if (!app) {
    const next = "galley " + quote(parent);
    throw new UsageError(`This folder is not open in Galley. Run ${next} and ask for the link again.`, "not-running", next);
  }
  const path = pathIn(app.root, folder ? parent : join(parent, basename(absolute)), folder);
  if (!folder) await (await DocStore.open(app.root)).resolveFile(path);
  const url = localLink(workspaceId(app.root), path, app.origin);
  if (isJson) printJson({ path, url, localId: localId(join(app.root, path), folder) });
  else print(url);
}
