import type { ServerResponse } from "node:http";
import { ConfluenceClient, type Person } from "../confluence/client.js";
import { findParent, PageLinks } from "../confluence/links.js";
import { Importer, personalSpaceLink } from "../confluence/import.js";
import { Publisher } from "../confluence/publish.js";
import { Pusher } from "../confluence/push.js";
import { forgetCredentials, loadCredentials, parseCredentials, saveCredentials } from "../confluence/settings.js";
import { HttpError, requireString, sendJson } from "./http.js";
import type { DocStore } from "./store.js";

interface Connection {
  client: ConfluenceClient;
  person: Person;
  site: string;
  publisher: Publisher;
  pusher: Pusher;
}

const MAX_PICTURE_BYTES = 10 * 1024 * 1024;
const PNG_SIGNATURE = "89504e470d0a1a0a";

/** Everything the app can ask about Confluence. Nothing here contacts Atlassian until the reader opens the publish panel. */
export class ConfluenceRoutes {
  readonly links: PageLinks;
  private connection: Promise<Connection | null> | null = null;

  constructor(private readonly store: DocStore) {
    this.links = new PageLinks(store.root);
  }

  async status(response: ServerResponse): Promise<void> {
    const connection = await this.current();
    sendJson(response, 200, connection ? { connected: true, site: connection.site, personName: connection.person.displayName } : { connected: false });
  }

  async connect(body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    const credentials = parseCredentials(requireString(body, "site"), requireString(body, "email"), requireString(body, "token"));
    const { client, person } = await ConfluenceClient.connect(credentials);
    await saveCredentials(credentials);
    this.connection = Promise.resolve(this.build(client, person, credentials.site));
    await this.status(response);
  }

  async disconnect(response: ServerResponse): Promise<void> {
    await forgetCredentials();
    this.connection = null;
    sendJson(response, 200, { connected: false });
  }

  async spaces(response: ServerResponse): Promise<void> {
    sendJson(response, 200, { spaces: await (await this.require()).client.spaces() });
  }

  async pages(spaceId: string, response: ServerResponse): Promise<void> {
    sendJson(response, 200, { pages: await (await this.require()).client.pages(spaceId) });
  }

  /** Local knowledge only, so the reader can show it on every doc without a request. */
  async page(path: string, response: ServerResponse): Promise<void> {
    const [doc, links] = await Promise.all([this.store.read(path), this.links.all()]);
    const link = links[path];
    const parent = findParent(path, links);
    sendJson(response, 200, {
      page: link ? { url: link.url, isCurrent: link.hash === doc.hash } : null,
      suggestedParent: parent ? { path: parent.path, pageId: parent.link.pageId, spaceId: parent.link.spaceId } : null,
    });
  }

  async publish(body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    const optional = (field: string): string | null => (body[field] === undefined || body[field] === null ? null : requireString(body, field));
    const { publisher } = await this.require();
    const result = await publisher.publish({
      path: requireString(body, "path"),
      spaceId: optional("spaceId"),
      parentId: optional("parentId"),
      pageId: null,
      baseHash: requireString(body, "baseHash"),
      pictures: parsePictures(body["pictures"]),
      overwrite: optional("overwrite"),
    });
    sendJson(response, 200, result);
  }

  /** Copies pages here. Without a page, the connected person's own space. */
  async import(body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    const { client, site } = await this.require();
    const page = body["page"] === null ? await personalSpaceLink(client, site) : requireString(body, "page");
    const pages = await new Importer(client, site, this.store, this.links).run(page, { folder: "", children: true });
    sendJson(response, 200, { pages });
  }

  async pushPlan(spaceId: string | null, response: ServerResponse): Promise<void> {
    sendJson(response, 200, await (await this.require()).pusher.plan({ spaceId: spaceId || null, canDraw: true }));
  }

  async push(body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    const { pusher } = await this.require();
    const byPath = body["pictures"] ?? {};
    if (typeof byPath !== "object") throw new HttpError(400, '"pictures" must be an object.');
    const pictures = new Map(Object.entries(byPath).map(([path, drawn]) => [path, parsePictures(drawn)] as const));
    const spaceId = typeof body["spaceId"] === "string" ? body["spaceId"] : "";
    sendJson(response, 200, await pusher.apply(requireString(body, "approval"), { spaceId: spaceId || null, canDraw: true }, pictures));
  }

  /** The file has already moved, so a problem with its page link must not look like a failed move. */
  async updateLinks(change: (links: PageLinks) => Promise<void>): Promise<void> {
    try {
      await change(this.links);
    } catch (error: unknown) {
      process.stderr.write(`galley: the Confluence page link was not updated: ${String(error)}\n`);
    }
  }

  private current(): Promise<Connection | null> {
    this.connection ??= this.open().catch((error: unknown) => {
      this.connection = null; // Try again next time: the network or the Keychain may be back.
      throw error;
    });
    return this.connection;
  }

  private async open(): Promise<Connection | null> {
    const credentials = await loadCredentials();
    if (!credentials) return null;
    const { client, person } = await ConfluenceClient.connect(credentials);
    return this.build(client, person, credentials.site);
  }

  private build(client: ConfluenceClient, person: Person, site: string): Connection {
    const publisher = new Publisher(client, person, site, this.store, this.links);
    return { client, person, site, publisher, pusher: new Pusher(client, site, this.store, this.links, publisher) };
  }

  private async require(): Promise<Connection> {
    const connection = await this.current();
    if (!connection) throw new HttpError(409, "Connect to Confluence first.", "not-connected");
    return connection;
  }
}

function parsePictures(value: unknown): Map<number, Uint8Array<ArrayBuffer>> {
  if (value === undefined) return new Map();
  if (typeof value !== "object" || value === null) throw new HttpError(400, '"pictures" must be an object.');
  return new Map(
    Object.entries(value).map(([index, data]) => {
      const content = typeof data === "string" ? Buffer.from(data, "base64") : Buffer.alloc(0);
      const isPng = content.subarray(0, 8).toString("hex") === PNG_SIGNATURE;
      if (!isPng || content.length > MAX_PICTURE_BYTES) throw new HttpError(400, `Picture ${index} must be a PNG under 10 MB.`);
      return [Number(index), new Uint8Array(content)];
    }),
  );
}
