import type { ServerResponse } from "node:http";
import { join, posix } from "node:path";
import { ConfluenceClient, ConfluenceError, type Person } from "../confluence/client.js";
import { findParent, PageLinks } from "../confluence/links.js";
import { personalSpaceLink } from "../confluence/import.js";
import { importInto, Mirror, mirrorOf, type Session } from "../confluence/mirror.js";
import { assertReachable, isWithin, mirrorAbove } from "../confluence/mirrors.js";
import { moveByHand } from "../confluence/mirror-files.js";
import { Publisher, PublishError, type PublishRequest } from "../confluence/publish.js";
import { Replacer } from "../confluence/replace.js";
import { Pusher, type PushOptions } from "../confluence/push.js";
import { forgetCredentials, loadCredentials, parseCredentials, saveCredentials } from "../confluence/settings.js";
import { HttpError, requireString, sendJson } from "./http.js";
import type { Doc } from "../core/types.js";
import { DocStore } from "./store.js";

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

  constructor(
    private readonly store: DocStore,
    private readonly mirror: Mirror,
  ) {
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
    const session = await this.require();
    const request: PublishRequest = {
      path: requireString(body, "path"),
      spaceId: optional("spaceId"),
      parentId: optional("parentId"),
      pageId: null,
      baseHash: requireString(body, "baseHash"),
      pictures: parsePictures(body["pictures"]),
      overwrite: optional("overwrite"),
    };
    const place = await this.placeInMirror(request.path);
    sendJson(response, 200, place ? await place.mirror.publish({ ...request, path: place.path }, session) : await session.publisher.publish(request));
  }

  /** What a fresh page in place of this doc's page would mean. Changes nothing. */
  async replacePlan(path: string, response: ServerResponse): Promise<void> {
    const place = await this.placeInMirror(path);
    const session = await this.require();
    const plan = place ? await place.mirror.replacePlan(place.path, { canDraw: true }, session) : await this.replacer(session).plan(path, { canDraw: true });
    sendJson(response, 200, { ...plan, path });
  }

  async replace(body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    const [path, approval] = [requireString(body, "path"), requireString(body, "approval")];
    const options = { canDraw: true, isAnyway: body["anyway"] === true, pictures: parsePictures(body["pictures"]) };
    const place = await this.placeInMirror(path);
    const session = await this.require();
    const result = place ? await place.mirror.replace(place.path, approval, options, session) : await this.replacer(session).apply(path, approval, options);
    sendJson(response, 200, { ...result, path });
  }

  private replacer({ client, person, site, publisher }: Session & Connection): Replacer {
    return new Replacer(client, person, site, this.store, this.links, publisher);
  }

  /** Moves a doc and the docs under it. */
  move(from: string, to: string): Promise<Doc> {
    return moveByHand(this.store, this.links, from, to);
  }

  async trash(path: string): Promise<string> {
    // While the settings are damaged, trashing still works. The next sync then brings the page back.
    const place = await this.placeInMirror(path).catch((error: unknown) => {
      if (error instanceof PublishError && error.code === "damaged") return null;
      throw error;
    });
    if (place) return posix.relative(this.store.root, join(place.root, await place.mirror.trash(place.path)));
    const trashedTo = await this.store.trash(path);
    await this.updateLinks((links) => links.move(path, trashedTo));
    return trashedTo;
  }

  /** The mirror this doc is in, which can belong to another docs folder than the open one. */
  private async placeInMirror(path: string): Promise<{ mirror: Mirror; root: string; path: string } | null> {
    const found = await mirrorOf(await this.store.locate(path));
    if (!found) return null;
    assertReachable(this.store.root, found);
    const mirror = found.root === this.store.root ? this.mirror : new Mirror(await DocStore.open(found.root));
    return { mirror, root: found.root, path: found.path };
  }

  /** True when the open folder has a mirror. Then only that is pushed. */
  private async hasMirror(): Promise<boolean> {
    const { root } = this.store;
    const above = await mirrorAbove(root);
    if (above && (root === above.folder || isWithin(root, above.folder))) {
      throw new PublishError("nested", `This folder is part of the copy of your space in ${above.root}. Open that folder to push.`);
    }
    return above?.root === root;
  }

  /** Copies pages here. Without a page, the connected person's own space. */
  async import(body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    const session = await this.require();
    if (body["page"] === null && (await mirrorAbove(this.store.root))) {
      throw new PublishError("mirrored", "Your personal space is already copied here. Sync it instead.");
    }
    const page = body["page"] === null ? await personalSpaceLink(session.client, session.site) : requireString(body, "page");
    const pages = await importInto(this.store, session, page, { folder: "", children: true });
    sendJson(response, 200, { pages });
  }

  async pushPlan(spaceId: string | null, response: ServerResponse): Promise<void> {
    const session = await this.require();
    const options: PushOptions = { spaceId: spaceId || null, canDraw: true };
    sendJson(response, 200, (await this.hasMirror()) ? await this.mirror.plan(options, session) : await session.pusher.plan(options));
  }

  async push(body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    const session = await this.require();
    const byPath = body["pictures"] ?? {};
    if (typeof byPath !== "object") throw new HttpError(400, '"pictures" must be an object.');
    const pictures = new Map(Object.entries(byPath).map(([path, drawn]) => [path, parsePictures(drawn)] as const));
    const spaceId = typeof body["spaceId"] === "string" ? body["spaceId"] : "";
    const [approval, options] = [requireString(body, "approval"), { spaceId: spaceId || null, canDraw: true }];
    sendJson(response, 200, (await this.hasMirror()) ? await this.mirror.push(approval, options, pictures, session) : await session.pusher.apply(approval, options, pictures));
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
    if (this.connection) return this.connection;
    const opening = this.open();
    this.connection = opening;
    const forget = (): void => {
      if (this.connection === opening) this.connection = null;
    };
    // Try again next time: the network or the Keychain may be back, or "galley connect" was run meanwhile.
    opening.then((connection) => connection ?? forget(), forget);
    return opening;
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

  /** After a token was refused, the next request reads it again. "galley connect" may have saved a new one. */
  forgetRefused(error: unknown): void {
    if (error instanceof ConfluenceError && error.code === "not-connected") this.connection = null;
  }

  async require(): Promise<Session & Connection> {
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
