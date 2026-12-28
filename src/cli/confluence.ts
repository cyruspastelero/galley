import { mkdir } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { ConfluenceClient, type Person } from "../confluence/client.js";
import { type ImportedPage, Importer } from "../confluence/import.js";
import { PageLinks } from "../confluence/links.js";
import { Publisher } from "../confluence/publish.js";
import { loadCredentials, parseCredentials, saveCredentials } from "../confluence/settings.js";
import { DocStore } from "../server/store.js";
import { count, locate } from "./locate.js";
import { print, printJson } from "./output.js";
import { UsageError } from "./usage.js";

const TOKEN_PAGE = "https://id.atlassian.com/manage-profile/security/api-tokens";

/** Asks in the terminal. The token is never echoed, and is never accepted as an argument, which would land in shell history. */
export async function connect(): Promise<void> {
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
  } finally {
    prompt.close();
  }
}

interface Session {
  client: ConfluenceClient;
  person: Person;
  site: string;
}

async function openSession(): Promise<Session> {
  const credentials = await loadCredentials();
  if (!credentials) throw new UsageError('Not connected to Confluence. Run "galley connect" in a terminal first.', "not-connected");
  return { ...(await ConfluenceClient.connect(credentials)), site: credentials.site };
}

interface PublishFlags {
  space: string | undefined;
  parent: string | undefined;
  overwrite: boolean;
  isJson: boolean;
}

export async function publish(file: string, flags: PublishFlags): Promise<void> {
  const { client, person, site } = await openSession();
  const { root, path } = locate(file, process.cwd());
  const store = await DocStore.open(root);
  const publisher = new Publisher(client, person, site, store, new PageLinks(store.root));
  const result = await publisher.publish({
    path,
    spaceId: flags.space === undefined ? null : await findSpace(client, flags.space),
    parentId: flags.parent ?? null,
    baseHash: null,
    pictures: new Map(),
    overwrite: flags.overwrite,
  });
  if (flags.isJson) return printJson(result);
  print(`${result.created ? "Created" : "Updated"} "${result.title}" as ${result.personName}: ${result.url}`);
  for (const note of result.notes) print(`${note.level}: ${note.message}`);
  if (result.notes.some((note) => note.message.startsWith("[Diagram"))) print("Diagrams are drawn by the app. Publish from there to include them.");
}

interface ImportFlags {
  into: string;
  children: boolean;
  isJson: boolean;
}

export async function importPages(page: string, { into, children, isJson }: ImportFlags): Promise<void> {
  const { client, site } = await openSession();
  await mkdir(into, { recursive: true });
  const store = await DocStore.open(into);
  const importer = new Importer(client, site, store, new PageLinks(store.root));
  const pages = await importer.run(page, { folder: "", children, onPage: isJson ? undefined : printPage });
  if (isJson) return printJson({ folder: store.root, pages });
  const partial = pages.filter(({ lost }) => lost.length > 0).length;
  print(`${count(pages.length, "page", "pages")} in ${store.root}.`);
  if (partial > 0) print(`${count(partial, "page has", "pages have")} parts Markdown cannot hold. Galley asks before it replaces those in Confluence.`);
}

function printPage({ result, path, reason, lost }: ImportedPage): void {
  print(`${result.padEnd(9)} ${path}${reason ? `: ${reason}` : ""}${lost.length ? ` (not included: ${lost.join(", ")})` : ""}`);
}

/** "changed" means the doc was edited after it was last published or imported. */
type PageState = "not-published" | "published" | "changed";

export async function list(folder: string, isJson: boolean): Promise<void> {
  const store = await DocStore.open(folder);
  const links = await new PageLinks(store.root).all();
  const docs = await Promise.all(
    (await store.list()).map(async ({ path, title }) => {
      const link = links[path];
      const state: PageState = !link ? "not-published" : (await store.read(path)).hash === link.hash ? "published" : "changed";
      return { path, title, state, url: link?.url ?? null };
    }),
  );
  if (isJson) return printJson({ folder: store.root, docs });
  for (const { path, title, state, url } of docs) print(`${state.padEnd(13)} ${path}  ${title}${url ? `  ${url}` : ""}`);
  if (docs.length === 0) print("There are no docs in this folder yet.");
}

async function findSpace(client: ConfluenceClient, key: string): Promise<string> {
  const space = (await client.spaces()).find((candidate) => candidate.key.toLowerCase() === key.toLowerCase());
  if (!space) throw new UsageError(`There is no space "${key}" that your account can see.`);
  return space.id;
}
