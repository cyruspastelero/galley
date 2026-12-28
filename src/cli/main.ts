#!/usr/bin/env node
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildCopy } from "../core/document.js";
import { guide } from "../core/guide.js";
import { fillTemplate, templates, titleFromPath, todayIso } from "../core/templates.js";
import type { CopyTarget } from "../core/types.js";
import { startServer, VERSION } from "../server/server.js";
import { DocStore } from "../server/store.js";
import { connect, publish } from "./confluence.js";
import { UsageError } from "./usage.js";
import { writeClipboard } from "./clipboard.js";
import { count, locate } from "./locate.js";

const DEFAULT_PORT = 4517;
const PORT_ATTEMPTS = 20;
const TARGETS: readonly string[] = ["confluence", "google", "markdown"] satisfies CopyTarget[];

const HELP = `galley ${VERSION}: docs your agents write, ready to paste into Confluence

  galley [folder]             Open a folder of Markdown docs (default: this folder)
  galley init [folder]        Create the folder and an AGENTS.md that teaches agents the format
  galley new <file.md>        Create a doc     --template ${templates.map(({ id }) => id).join("|")}  --title "…"
  galley check <file.md>...   List what will not survive a paste. Exits 1 on warnings
  galley copy <file.md>       Copy a doc       --to confluence|google|markdown
  galley connect              Connect your Confluence account (the token goes in the macOS Keychain)
  galley publish <file.md>    Create or update the Confluence page, as you
                              --space KEY  --parent <page id>  --overwrite
  galley guide                Print the writing guide for an agent

  --port <number>   Port to use (default ${DEFAULT_PORT}, or the next free one)
  --no-open         Do not open the browser
  --version, --help
`;

function print(text: string): void {
  process.stdout.write(`${text}\n`);
}

function openBrowser(url: string): void {
  const [command, args] =
    process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  // The address is already printed, so a machine without a browser is not an error.
  spawn(command as string, args as string[], { stdio: "ignore", detached: true }).on("error", () => undefined).unref();
}

async function serve(folder: string, port: number | null, shouldOpen: boolean): Promise<void> {
  const first = port ?? DEFAULT_PORT;
  const attempts = port === null ? PORT_ATTEMPTS : 1;
  for (let offset = 0; offset < attempts; offset += 1) {
    try {
      const server = await startServer(folder, first + offset);
      print(`Galley is open at ${server.terminalLink}\nDocs folder: ${resolve(folder)}\nPress Ctrl+C to stop.`);
      if (shouldOpen) openBrowser(server.browserLink());
      for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void server.close().then(() => process.exit(0)));
      return;
    } catch (error: unknown) {
      if (!(error instanceof Error && "code" in error && error.code === "EADDRINUSE")) throw error;
    }
  }
  throw new UsageError(`Port ${first} is in use. Choose another with --port.`);
}

async function init(folder: string): Promise<void> {
  await mkdir(folder, { recursive: true });
  const file = join(folder, "AGENTS.md");
  try {
    await writeFile(file, guide, { flag: "wx" });
    print(`Created ${resolve(file)}`);
  } catch (error: unknown) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    print(`${resolve(file)} already exists, so it was left alone. "galley guide" prints the current guide.`);
  }
  print(`Next: galley ${folder}`);
}

async function create(file: string, template: string, title: string | undefined): Promise<void> {
  const markdown = fillTemplate(template, title ?? titleFromPath(basename(file)), todayIso());
  if (markdown === null) throw new UsageError(`There is no template "${template}". Use one of: ${templates.map(({ id }) => id).join(", ")}.`);
  await mkdir(dirname(resolve(file)), { recursive: true });
  const store = await DocStore.open(dirname(resolve(file)));
  await store.create(basename(file), markdown);
  print(resolve(file));
}

async function check(files: string[]): Promise<void> {
  let warnings = 0;
  for (const file of files) {
    const { root, path } = locate(file, process.cwd());
    const { notes, assets } = await (await DocStore.open(root)).read(path);
    for (const note of notes) print(`${file}:${note.line} ${note.level}: ${note.message}`);
    warnings += notes.filter((note) => note.level === "warning").length;
    const extra = assets.length ? ` ${count(assets.length, "picture or diagram", "pictures or diagrams")} to copy separately.` : "";
    print(`${file}: ${notes.length === 0 ? "ready to paste." : `${count(notes.length, "note", "notes")}.`}${extra}`);
  }
  if (warnings > 0) process.exitCode = 1;
}

async function copy(file: string, target: string): Promise<void> {
  if (!TARGETS.includes(target)) throw new UsageError(`--to must be one of: ${TARGETS.join(", ")}.`);
  const { root, path } = locate(file, process.cwd());
  const doc = await (await DocStore.open(root)).read(path);
  const result = buildCopy(path, doc.markdown, target as CopyTarget);
  await writeClipboard(result.html, result.text);
  print(`Copied ${file} for ${target}.`);
  for (const note of result.notes) print(`${note.level}: ${note.message}`);
  if (result.assets.length) print(`Copy from the app: ${count(result.assets.length, "picture or diagram", "pictures or diagrams")}.`);
}

function parsePort(value: string | undefined): number | null {
  if (value === undefined) return null;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new UsageError("--port must be a number from 0 to 65535.");
  return port;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      port: { type: "string" },
      "no-open": { type: "boolean", default: false },
      template: { type: "string", default: "blank" },
      title: { type: "string" },
      to: { type: "string", default: "confluence" },
      space: { type: "string" },
      parent: { type: "string" },
      overwrite: { type: "boolean", default: false },
      version: { type: "boolean", short: "v", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) return print(HELP);
  if (values.version) return print(VERSION);
  const [command, ...rest] = positionals;
  const needFile = (): string => {
    if (rest[0] === undefined) throw new UsageError(`"galley ${command}" needs a file. For example: galley ${command} plan.md`);
    return rest[0];
  };
  switch (command) {
    case "init":
      return init(rest[0] ?? ".");
    case "new":
      return create(needFile(), values.template, values.title);
    case "check":
      needFile();
      return check(rest);
    case "copy":
      return copy(needFile(), values.to);
    case "connect":
      return connect();
    case "publish":
      return publish(needFile(), { space: values.space, parent: values.parent, overwrite: values.overwrite });
    case "guide":
      return print(guide);
    default:
      return serve(command ?? ".", parsePort(values.port), !values["no-open"]);
  }
}

main().catch((error: unknown) => {
  const isMissing = error instanceof Error && "code" in error && error.code === "ENOENT";
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`galley: ${isMissing ? "That file or folder does not exist." : message}\n`);
  process.exitCode = 1;
});
