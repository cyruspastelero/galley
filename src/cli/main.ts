#!/usr/bin/env node
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildCopy } from "../core/document.js";
import { guide } from "../core/guide.js";
import { templates, titleFromPath } from "../core/templates.js";
import type { CopyTarget } from "../core/types.js";
import { VERSION } from "../server/server.js";
import { createFromTemplate } from "../server/new-doc.js";
import { DEFAULT_PORT, linkTo, serve } from "./running.js";
import { connect, disconnect, importPages, list, move, publish, push } from "./confluence.js";
import { diagrams } from "./diagrams.js";
import { diagramNotes, draw, iconNotes, printExamples, printIcons } from "./draw.js";
import { history } from "./history.js";
import { live } from "./live.js";
import { replace } from "./replace.js";
import { surveyCommand } from "./survey.js";
import { exportDocs } from "./export.js";
import { bulkSync, sync } from "./sync.js";
import { installSkills, writeInstructions } from "./instructions.js";
import { describeError, print, printable, printJson } from "./output.js";
import { update } from "./update.js";
import { UsageError } from "./usage.js";
import { where } from "./where.js";
import { writeClipboard } from "./clipboard.js";
import { count, localPath, locate, openDocs } from "./locate.js";

const TARGETS: readonly string[] = ["confluence", "google", "markdown"] satisfies CopyTarget[];

const HELP = `galley ${VERSION}: docs your agents write, ready to paste into Confluence

  galley [folder]             Open a folder of Markdown docs or reuse the running app (default: this folder)
  galley link <file|folder>   Print a local link for a doc or folder in the running app
  galley init [folder]        Set up a new or existing folder for agents: an AGENTS.md and the skills
  galley skills               Install the skills for every project, in ~/.claude and ~/.agents
  galley where "<title>"      Find the doc to edit or suggest a place for a new one. Changes nothing
                              --in <folder> accepts a path or local ID. --mine looks in its synced personal space
  galley new <file.md>        Create a doc     --title "…"  --template <name>
                              One page: ${templates.filter(({ pages }) => pages === 1).map(({ id }) => id).join(", ")}
                              With pages under it: ${templates.filter(({ pages }) => pages > 1).map(({ id }) => id).join(", ")}
  galley check <file.md>...   List what will not survive a paste, and mistakes in diagrams. Exits 1 on warnings
                              Also checks an icon you made: assets/icons/<name>.svg
  galley draw <file>          Draw the diagrams of a doc or a .mmd file as SVG pictures, beside the file
                              --out <file.svg> puts them somewhere else
                              --example [kind] prints a diagram to start from  --icons lists the icons
  galley diagrams <file>      Read a .drawio file, or the draw.io diagrams of a doc: boxes, arrows, words and a Mermaid draft
                              --against <file.md|file.mmd> lists what a redrawn diagram changes. Exits 0 when all is the same,
                              1 on a difference, 2 when nothing differs but not everything could be compared
                              --page <name> reads only that page of the file
  galley list [folder]        List the docs, and which of them are Confluence pages
  galley survey [folder]      List what needs work before a cleanup: old diagrams left by tool (draw.io, Gliffy, Lucidchart
                              and others), pictures to look at, parts only Confluence has, empty, double, deep, long and
                              old pages, broken links, and names. Changes nothing
                              --authors also asks Confluence who else is listed on each page. "galley replace" takes
                              such a name off
  galley move <from> <to>     Move or rename a doc and the docs under it, updating local links
                              Moving them into your local Confluence copy clears their links to original pages
  galley live start <file>    Show who is working on this doc for two minutes. Give --agent <name> and optionally --line <number>
  galley live update <id>     Renew the live edit for two minutes. Use --line <number> to move to another line
  galley live finish <id>     Stop showing this live edit
  galley history <file.md>    List the versions of a doc that Galley saw, newest first. Also for a doc that is gone
                              --show <version> prints one  --since <version> lists what changed after it, and what is gone
                              --restore <version> --from <version you saw last> puts one back. Keeps the text it replaces,
                              and stops when the doc has changed since
  galley copy <file.md>       Copy a doc       --to confluence|google|markdown
  galley export [folder]      Save the docs in a folder with their pictures, as <folder>.zip
                              --out <file.zip|new folder> chooses the place, as a ZIP file or as plain Markdown files
  galley connect              Show the connected sites, and connect one more (the token goes in the macOS Keychain)
                              Each site keeps its own account, and Galley uses the one the docs or the address belong to
  galley disconnect <site>    Disconnect one site and delete its token
  galley publish <file.md>    Create or update the Confluence page, as you
                              --space KEY  --parent <page id>  --page <page link>  --overwrite <approval>
                              For docs linked by hand or imported from a folder URL, use Update original in My docs
  galley import <link>        Copy a Confluence page, folder or space as docs
                              --mine (your personal space)  --into <folder>  --no-children
  galley sync [folder]        Copy or refresh your whole personal space, even from a subfolder of the copy
                              Leaves Confluence unchanged. --off stops syncing and publishing this copy  --on starts again
  galley bulk-sync [folder]   Refresh one folder in your personal copy and review what to send
                              The docs root and the root of the copy both select the entire personal space
                              --apply <approval> sends only the changes you reviewed
  galley push [folder]        Show what would change in Confluence: new, moved, edited and deleted docs
                              From the docs root or inside its personal copy, push covers the whole personal space
                              Use bulk-sync for one folder in that copy
                              --apply <approval> sends only the ready changes  --space KEY for new docs
                              Deletes only pages you created in your personal space
  galley replace <file.md>    Put a new page in place of the doc's page, because Confluence never takes a name off its list
                              Shows the plan  --apply <approval> does exactly that  --anyway even when only you are listed
                              --change-author includes trashing another creator's original in your personal space
                              --cancel previews dropping a half-made page. Use --cancel --apply <approval> to confirm
  galley guide                Print the writing guide for an agent
  galley update               Install the newest version of Galley from GitHub

  --site <address>  Which connected site to use, when there are several and the docs do not say
  --port <number>   Port to use (default ${DEFAULT_PORT}, or the next free one)
  --no-open         Do not open the browser
  --json            Print one JSON object. Works with link, where, new, check, draw, diagrams, list, survey, move, export, live, history, publish, replace, import, sync, bulk-sync, push and update
  --version, --help
`;

async function init(folder: string): Promise<void> {
  await mkdir(folder, { recursive: true });
  report([...(await writeInstructions(folder)), ...(await installSkills(folder, { followLinks: false }))]);
  print(`Next: galley ${folder}`);
}

function report(lines: string[]): void {
  for (const line of lines) print(line);
}

async function create(file: string, template: string, title: string | undefined, isJson: boolean): Promise<void> {
  if (!templates.some(({ id }) => id === template)) throw new UsageError(`There is no template "${template}". Use one of: ${templates.map(({ id }) => id).join(", ")}.`);
  await mkdir(dirname(resolve(file)), { recursive: true });
  const store = await openDocs(dirname(resolve(file)));
  const made = (await createFromTemplate(store, basename(file), title ?? titleFromPath(basename(file)), template))!;
  const under = made.under.map((path) => resolve(dirname(resolve(file)), path));
  if (isJson) printJson({ file: resolve(file), title: made.doc.title, ...(under.length ? { under } : {}) });
  else for (const path of [resolve(file), ...under]) print(path);
}

async function check(files: string[], isJson: boolean): Promise<void> {
  let warnings = 0;
  const results = [];
  for (const file of files) {
    if (extname(file).toLowerCase() === ".svg") {
      const notes = await iconNotes(file);
      warnings += notes.length;
      results.push({ file, notes, pictures: 0 });
      if (!isJson) print(notes.length ? notes.map(({ message }) => `${file}: ${message}`).join("\n") : `${file}: ready.`);
      continue;
    }
    const { root, path } = locate(file, process.cwd());
    const { notes: found, assets, markdown } = await (await openDocs(root)).read(path);
    const notes = [...found, ...(await diagramNotes(markdown, { root, path }))];
    warnings += notes.filter((note) => note.level === "warning").length;
    results.push({ file, notes, pictures: assets.length });
    if (isJson) continue;
    for (const note of notes) print(`${file}:${note.line} ${note.level}: ${note.message}`);
    const extra = assets.length ? ` ${count(assets.length, "picture or diagram", "pictures or diagrams")} to copy separately.` : "";
    print(`${file}: ${notes.length === 0 ? "ready to paste." : `${count(notes.length, "note", "notes")}.`}${extra}`);
  }
  if (isJson) printJson({ ok: warnings === 0, files: results });
  if (warnings > 0) process.exitCode = 1;
}

async function copy(file: string, target: string): Promise<void> {
  if (!TARGETS.includes(target)) throw new UsageError(`--to must be one of: ${TARGETS.join(", ")}.`);
  const { root, path } = locate(file, process.cwd());
  const doc = await (await openDocs(root)).read(path);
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
  const { values, positionals, tokens } = parseArgs({
    allowPositionals: true,
    tokens: true,
    options: {
      port: { type: "string" },
      "no-open": { type: "boolean", default: false },
      template: { type: "string", default: "blank" },
      title: { type: "string" },
      to: { type: "string", default: "confluence" },
      space: { type: "string" },
      parent: { type: "string" },
      page: { type: "string" },
      overwrite: { type: "string" },
      site: { type: "string" },
      mine: { type: "boolean", default: false },
      in: { type: "string", default: "." },
      apply: { type: "string" },
      on: { type: "boolean", default: false },
      off: { type: "boolean", default: false },
      out: { type: "string" },
      example: { type: "boolean", default: false },
      against: { type: "string" },
      icons: { type: "boolean", default: false },
      cancel: { type: "boolean", default: false },
      authors: { type: "boolean", default: false },
      agent: { type: "string" },
      line: { type: "string" },
      show: { type: "string" },
      since: { type: "string" },
      restore: { type: "string" },
      from: { type: "string" },
      anyway: { type: "boolean", default: false },
      "change-author": { type: "boolean", default: false },
      into: { type: "string", default: "." },
      "no-children": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      version: { type: "boolean", short: "v", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) return print(HELP);
  if (values.version) return print(VERSION);
  const [command, ...rest] = positionals;
  if (command !== "live" && (values.agent !== undefined || values.line !== undefined)) throw new UsageError('--agent and --line go with "galley live".');
  const needFile = (): string => {
    if (rest[0] === undefined) throw new UsageError(`"galley ${command}" needs a file. For example: galley ${command} plan.md`);
    return rest[0];
  };
  switch (command) {
    case "init":
      return init(rest[0] ?? ".");
    case "link":
      if (rest.length !== 1) throw new UsageError('Give "galley link" one file or folder, for example galley link plans/review.md.');
      return linkTo(rest[0]!, values.json);
    case "skills":
      return report(await installSkills(homedir(), { followLinks: true }));
    case "live": {
      const options = tokens.flatMap((token) => token.kind === "option" ? [token.name] : []);
      if (new Set(options).size !== options.length || options.some((name) => !["agent", "line", "json"].includes(name))) {
        throw new UsageError('Use --agent, --line and --json at most once each with "galley live".');
      }
      return live(rest, { agent: values.agent, line: values.line, isJson: values.json });
    }
    case "move":
      if (rest[1] === undefined) throw new UsageError('"galley move" needs two paths. For example: galley move plan.md plans/plan.md');
      return move(needFile(), rest[1], values.json);
    case "new":
      return create(needFile(), values.template, values.title, values.json);
    case "where":
      if (rest.length !== 1) throw new UsageError('Give "galley where" one title in quotes, for example galley where "Payments: Refund plan".');
      return where(rest[0]!, localPath(values.in), values.mine, values.json);
    case "check":
      needFile();
      return check(rest, values.json);
    case "draw":
      if (values.example) return printExamples(rest[0]);
      if (values.icons) return printIcons(values.json);
      return draw(needFile(), values.out, values.json);
    case "diagrams":
      return diagrams(needFile(), { against: values.against, page: values.page, isJson: values.json });
    case "list":
      return list(localPath(rest[0] ?? "."), values.json);
    case "survey":
      return surveyCommand(rest[0] ?? ".", values.json, values.authors);
    case "import":
      if ((rest[0] === undefined) !== values.mine) throw new UsageError('"galley import" needs the address of a Confluence page, folder or space, or --mine for your personal space.');
      return importPages(rest[0] ?? null, { into: values.into, children: !values["no-children"], site: values.site, isJson: values.json });
    case "replace":
      return replace(needFile(), { apply: values.apply, anyway: values.anyway, changeAuthor: values["change-author"], cancel: values.cancel, site: values.site, isJson: values.json });
    case "sync":
      return sync(rest[0] ?? ".", { on: values.on, off: values.off, site: values.site, isJson: values.json });
    case "bulk-sync":
      if (rest.length > 1 || tokens.some((token) => token.kind === "option" && token.name !== "apply" && token.name !== "json")) {
        throw new UsageError('Use "galley bulk-sync [folder] [--apply <approval>] [--json]". It uses the site and personal space this folder copies.');
      }
      return bulkSync(rest[0] ?? ".", { apply: values.apply, isJson: values.json });
    case "push":
      return push(rest[0] ?? ".", { space: values.space, apply: values.apply, site: values.site, isJson: values.json });
    case "history":
      return history(needFile(), { show: values.show, since: values.since, restore: values.restore, from: values.from, isJson: values.json });
    case "copy":
      return copy(needFile(), values.to);
    case "export":
      if (rest.length > 1) throw new UsageError('Give "galley export" one folder, for example galley export plans --out plans.zip.');
      return exportDocs(rest[0] ?? ".", values.out, values.json);
    case "connect":
      return connect(values.json);
    case "disconnect":
      return disconnect(rest[0], values.json);
    case "publish":
      return publish(needFile(), { space: values.space, parent: values.parent, page: values.page, overwrite: values.overwrite, site: values.site, isJson: values.json });
    case "update":
      if (rest.length || tokens.some((token) => token.kind === "option" && token.name !== "json")) throw new UsageError('Use "galley update" by itself. It updates Galley, not a doc.');
      return update(values.json);
    case "guide":
      return print(guide);
    default:
      return serve(command ?? ".", parsePort(values.port), !values["no-open"]);
  }
}

main().catch((error: unknown) => {
  const problem = describeError(error);
  // An agent reading JSON gets its answer in one place, whatever happens.
  if (process.argv.includes("--json")) printJson({ error: problem });
  else {
    process.stderr.write(`galley: ${printable(problem.message)}\n`);
    if (problem.approval) process.stderr.write(`${printable(problem.url ?? "")}\nTo go ahead, run it again with --overwrite ${problem.approval}\n`);
    if (problem.next) process.stderr.write(`Run this next: ${printable(problem.next)}\n`);
  }
  process.exitCode = 1;
});
