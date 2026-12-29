import { mkdir, realpath } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { ConfluenceClient, parseSite } from "../confluence/client.js";
import { ImportError, type ImportedPage, parsePageLink, personalSpaceLink } from "../confluence/import.js";
import { PageLinks } from "../confluence/links.js";
import { importInto, Mirror, mirrorOf, type Session } from "../confluence/mirror.js";
import { moveByHand } from "../confluence/mirror-files.js";
import { isWithin, mirrorAbove } from "../confluence/mirrors.js";
import { Publisher, PublishError, type PublishRequest } from "../confluence/publish.js";
import { type PushAction, Pusher, type PushOptions, type PushStep } from "../confluence/push.js";
import { openSessionOn, siteOfAddress, siteOfDoc, siteOfFolder } from "../confluence/sessions.js";
import { forgetCredentials, listAccounts, parseCredentials, saveCredentials } from "../confluence/settings.js";
import type { DocStore } from "../server/store.js";
import { count, locate, openDocs } from "./locate.js";
import { print, printJson } from "./output.js";
import { UsageError } from "./usage.js";

const TOKEN_PAGE = "https://id.atlassian.com/manage-profile/security/api-tokens";

/** Asks in the terminal. The token is never echoed, and is never accepted as an argument, which would land in shell history. */
export async function connect(isJson: boolean): Promise<void> {
  const accounts = await listAccounts();
  if (isJson) return printJson({ sites: accounts.map(({ site }) => site) });
  for (const { site, email } of accounts) print(`Connected: ${site} as ${email}`);
  if (!process.stdin.isTTY) throw new UsageError('Run "galley connect" yourself in a terminal. It asks for your API token.');
  let isHidden = false;
  const output = new Writable({
    write(chunk: Buffer, _encoding, done) {
      if (!isHidden) process.stdout.write(chunk);
      done();
    },
  });
  const prompt = createInterface({ input: process.stdin, output, terminal: true });
  try {
    const site = await prompt.question("Confluence address (acme.atlassian.net): ");
    const email = await prompt.question("Email you sign in with: ");
    print(`Create an API token at ${TOKEN_PAGE}`);
    process.stdout.write("API token (hidden): ");
    isHidden = true;
    const token = await prompt.question("");
    print("");
    const credentials = parseCredentials(site, email, token);
    const { person } = await ConfluenceClient.connect(credentials);
    await saveCredentials(credentials);
    print(`Connected to ${credentials.site} as ${person.displayName}.`);
    const others = accounts.map((account) => account.site).filter((other) => other !== credentials.site);
    if (others.length) print(`Still connected: ${others.join(", ")}.`);
  } finally {
    prompt.close();
  }
}

/** Without a site, only when there is one, so the wrong account is never disconnected. */
export async function disconnect(asked: string | undefined, isJson: boolean): Promise<void> {
  const site = asked === undefined ? null : siteNamed(asked);
  const removed = await forgetCredentials(site);
  if (!removed) throw new UsageError(site === null ? "No site is connected." : `${site} is not connected.`);
  const others = (await listAccounts()).map((account) => account.site);
  if (isJson) return printJson({ removed: removed.site, sites: others });
  print(`Disconnected ${removed.site}. Its token was deleted from the Keychain.${others.length ? ` Still connected: ${others.join(", ")}.` : ""}`);
}

function siteNamed(asked: string): string {
  const site = parseSite(asked);
  if (site === null) throw new UsageError(`"${asked}" is not a Confluence address. Use one like acme.atlassian.net.`);
  return site;
}

/** `asked` is what --site says, and `known` the site the docs or the address belong to. With several sites, Galley does not guess. */
export async function openSession(asked: string | undefined, known: string | null): Promise<Session> {
  const sites = (await listAccounts()).map((account) => account.site);
  const site = asked === undefined ? (known ?? (sites.length > 1 ? null : (sites[0] ?? ""))) : siteNamed(asked);
  if (site === null) throw new UsageError(`You are connected to ${sites.join(" and ")}. Say which one with --site, for example: --site ${sites[0]}`);
  const session = await openSessionOn(site);
  if (!session) throw new UsageError('Not connected to Confluence. Run "galley connect" in a terminal first.', "not-connected");
  return session;
}

interface PublishFlags {
  space: string | undefined;
  parent: string | undefined;
  page: string | undefined;
  overwrite: string | undefined;
  site: string | undefined;
  isJson: boolean;
}

export async function publish(file: string, flags: PublishFlags): Promise<void> {
  const { root, path } = locate(file, process.cwd());
  const store = await openDocs(root);
  const session = await openSession(flags.site, siteOfAddress(flags.page ?? "") ?? (await siteOfDoc(store, path)));
  const { client, person, site } = session;
  const request: PublishRequest = {
    path,
    spaceId: flags.space === undefined ? null : await findSpace(client, flags.space),
    parentId: flags.parent ?? null,
    pageId: flags.page === undefined ? null : pageIdOf(flags.page, site),
    baseHash: null,
    pictures: new Map(),
    overwrite: flags.overwrite ?? null,
  };
  const found = await mirrorOf(await store.locate(path));
  const result = found
    ? await new Mirror(await openDocs(found.root)).publish({ ...request, path: found.path }, session)
    : await new Publisher(client, person, site, store, new PageLinks(store.root)).publish(request);
  if (flags.isJson) return printJson(result);
  print(`${result.created ? "Created" : "Updated"} "${result.title}" as ${result.personName}: ${result.url}`);
  for (const note of result.notes) print(`${note.level}: ${note.message}`);
  if (result.notes.some((note) => note.message.startsWith("[Diagram"))) print("Diagrams are drawn by the app. Publish from there to include them.");
}

function pageIdOf(link: string, site: string): string {
  const target = parsePageLink(link, site);
  if ("pageId" in target) return target.pageId;
  throw new ImportError("--page needs the address of a page, not of a space.");
}

interface ImportFlags {
  into: string;
  children: boolean;
  site: string | undefined;
  isJson: boolean;
}

/** Null brings in the connected person's own space. */
export async function importPages(page: string | null, { into, children, site, isJson }: ImportFlags): Promise<void> {
  const folder = await realpath(into).catch(() => resolve(into)); // It may not be there yet.
  const session = await openSession(site, siteOfAddress(page ?? "") ?? (await siteOfFolder(folder)));
  await mkdir(into, { recursive: true });
  const store = await openDocs(into);
  if (page === null && (await mirrorAbove(store.root))) throw new PublishError("mirrored", 'Your personal space is already copied here. Run "galley sync" instead.');
  const pages = await importInto(store, session, page ?? (await personalSpaceLink(session.client, session.site)), { folder: "", children, onPage: isJson ? undefined : printPage });
  if (isJson) return printJson({ folder: store.root, pages });
  const partial = pages.filter(({ lost }) => lost.length > 0).length;
  print(`${count(pages.length, "page", "pages")} in ${store.root}.`);
  if (partial > 0) print(`${count(partial, "page has", "pages have")} parts Markdown cannot hold. They stay on the page. Galley asks first when an edit would remove one.`);
}

function printPage({ result, path, reason, lost, diagrams = [] }: ImportedPage): void {
  print(`${result.padEnd(9)} ${path}${reason ? `: ${reason}` : ""}${lost.length ? ` (kept in Confluence, not editable here: ${lost.join(", ")})` : ""}`);
  for (const { name, file, problem } of diagrams) print(`          draw.io "${name}": ${file ?? `not copied. ${problem}`}`);
}

interface PushFlags {
  space: string | undefined;
  apply: string | undefined;
  site: string | undefined;
  isJson: boolean;
}

const VERBS: Record<PushAction, string> = { create: "create", move: "move", update: "update", delete: "delete", blocked: "BLOCKED" };

/** Without `apply` it only shows what would change. */
export async function push(folder: string, flags: PushFlags): Promise<void> {
  const store = await openDocs(folder);
  const session = await openSession(flags.site, await siteOfFolder(store.root));
  const { client } = session;
  const pusher = await pusherFor(store, session);
  const options = { spaceId: flags.space === undefined ? null : await findSpace(client, flags.space), canDraw: false };
  const command = `galley push ${quote(folder)}${flags.space === undefined ? "" : ` --space ${quote(flags.space)}`}${flags.site === undefined ? "" : ` --site ${quote(flags.site)}`}`;
  return reportPush(command, flags, pusher, options);
}

/** A bulk review pulls changes before it shows what is ready to send. */
export async function reportPush(command: string, flags: Pick<PushFlags, "apply" | "isJson">, pusher: Pick<Pusher, "plan" | "apply">, options: PushOptions): Promise<void> {
  if (flags.apply !== undefined) {
    const result = await pusher.apply(flags.apply, options);
    if (result.failed) process.exitCode = 1;
    if (flags.isJson) return printJson(result);
    for (const step of result.done) printStep(step);
    if (result.failed) print(`Stopped at "${result.failed.title}": ${result.failed.reason} Nothing after it was changed.`);
    return print(`${count(result.done.length, "change", "changes")} made in Confluence.`);
  }
  const plan = await pusher.plan(options);
  if (flags.isJson) return printJson(plan);
  if (options.scope !== undefined) print("Refreshed this folder from Confluence. Nothing was sent to Confluence.");
  for (const { title, path, site } of plan.leftOut) print(`left out ${title}  (${path}): it belongs to ${site}`);
  if (plan.steps.length === 0) return print(`${plan.leftOut.length ? plan.site : "Confluence"} already matches this folder.`);
  for (const step of plan.steps) printStep(step);
  if (plan.steps.every(({ action }) => action === "blocked")) return;
  const notice = options.scope === undefined ? "Nothing has changed yet. " : "";
  print(`\n${notice}Deleted pages go to Confluence's trash.\nTo make these changes: ${command} --apply ${plan.approval}`);
}

/** Where there is a copy of the space, only that is pushed, and always as a whole. */
async function pusherFor(store: DocStore, session: Session): Promise<Pick<Pusher, "plan" | "apply">> {
  const found = await mirrorAbove(store.root);
  if (found && (store.root === found.root || store.root === found.folder || isWithin(store.root, found.folder))) {
    const mirror = new Mirror(await openDocs(found.root));
    const assertOwn = ({ spaceId }: PushOptions): void => {
      if (spaceId !== null && spaceId !== found.record.spaceId) throw new PublishError("wrong-space", `Docs in "${found.record.folder}" only go to "${found.record.spaceName}".`);
    };
    return {
      plan: async (options) => (assertOwn(options), mirror.plan(options, session)),
      apply: async (approval, options) => (assertOwn(options), mirror.push(approval, options, new Map(), session)),
    };
  }
  const links = new PageLinks(store.root);
  return new Pusher(session.client, session.site, store, links, new Publisher(session.client, session.person, session.site, store, links));
}

/** So the printed command can be pasted, whatever the folder is called. */
export function quote(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

function printStep({ action, path, title, detail, notes }: PushStep): void {
  print(`${VERBS[action].padEnd(8)} ${title}  (${path})${detail ? `${action === "blocked" ? ": " : ", under "}${detail}` : ""}`);
  for (const note of notes) print(`         ${note}`);
}

/** Keeps the Confluence page, which a plain file move would lose. */
export async function move(from: string, to: string, isJson: boolean): Promise<void> {
  const source = locate(from, process.cwd());
  const store = await openDocs(source.root);
  const target = relative(source.root, resolve(to)).split(sep).join("/");
  const doc = await moveByHand(store, new PageLinks(store.root), source.path, target);
  if (isJson) return printJson({ from: source.path, path: doc.path });
  print(`Moved ${source.path} to ${doc.path}.`);
}

/** "changed" means the doc was edited after it was last published or imported. */
type PageState = "not-published" | "published" | "changed";
/** Where there is a copy of the space: whether a doc is in it, or stays on this computer. */
type View = "confluence" | "local";

export async function list(folder: string, isJson: boolean): Promise<void> {
  const store = await openDocs(folder);
  const links = await new PageLinks(store.root).all();
  const mirror = await mirrorAbove(store.root);
  const viewOf = (path: string): { view?: View } => (mirror ? { view: isWithin(join(store.root, path), mirror.folder) ? "confluence" : "local" } : {});
  const docs = await Promise.all(
    (await store.list()).map(async ({ path, title }) => {
      const link = links[path];
      const state: PageState = !link ? "not-published" : (await store.read(path)).hash === link.hash ? "published" : "changed";
      return { path, title, state, url: link?.url ?? null, ...viewOf(path) };
    }),
  );
  if (isJson) return printJson({ folder: store.root, docs });
  for (const { path, title, state, url, view } of docs) print(`${view ? view.padEnd(11) : ""}${state.padEnd(13)} ${path}  ${title}${url ? `  ${url}` : ""}`);
  if (docs.length === 0) print("There are no docs in this folder yet.");
}

async function findSpace(client: ConfluenceClient, key: string): Promise<string> {
  const space = (await client.spaces()).find((candidate) => candidate.key.toLowerCase() === key.toLowerCase());
  if (!space) throw new UsageError(`There is no space "${key}" that your account can see.`);
  return space.id;
}
