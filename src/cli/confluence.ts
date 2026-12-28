import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { ConfluenceClient } from "../confluence/client.js";
import { PageLinks } from "../confluence/links.js";
import { Publisher } from "../confluence/publish.js";
import { loadCredentials, parseCredentials, saveCredentials } from "../confluence/settings.js";
import { DocStore } from "../server/store.js";
import { locate } from "./locate.js";
import { UsageError } from "./usage.js";

const TOKEN_PAGE = "https://id.atlassian.com/manage-profile/security/api-tokens";

function print(text: string): void {
  process.stdout.write(`${text}\n`);
}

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

interface PublishFlags {
  space: string | undefined;
  parent: string | undefined;
  overwrite: boolean;
}

export async function publish(file: string, flags: PublishFlags): Promise<void> {
  const credentials = await loadCredentials();
  if (!credentials) throw new UsageError('Not connected to Confluence. Run "galley connect" in a terminal first.');
  const { client, person } = await ConfluenceClient.connect(credentials);
  const { root, path } = locate(file, process.cwd());
  const store = await DocStore.open(root);
  const publisher = new Publisher(client, person, credentials.site, store, new PageLinks(store.root));
  const result = await publisher.publish({
    path,
    spaceId: flags.space === undefined ? null : await findSpace(client, flags.space),
    parentId: flags.parent ?? null,
    baseHash: null,
    pictures: new Map(),
    overwrite: flags.overwrite,
  });
  print(`${result.created ? "Created" : "Updated"} "${result.title}" as ${result.personName}: ${result.url}`);
  for (const note of result.notes) print(`${note.level}: ${note.message}`);
  if (result.notes.some((note) => note.message.startsWith("[Diagram"))) print("Diagrams are drawn by the app. Publish from there to include them.");
}

async function findSpace(client: ConfluenceClient, key: string): Promise<string> {
  const space = (await client.spaces()).find((candidate) => candidate.key.toLowerCase() === key.toLowerCase());
  if (!space) throw new UsageError(`There is no space "${key}" that your account can see.`);
  return space.id;
}
