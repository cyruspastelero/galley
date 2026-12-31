import type { ServerResponse } from "node:http";
import { join, posix } from "node:path";
import { ConfluenceClient, ConfluenceError, type Person } from "../confluence/client.js";
import { withDrawings } from "../confluence/drawings.js";
import { findParent, PageLinks } from "../confluence/links.js";
import { parsePageLink, personalSpaceLink } from "../confluence/import.js";
import { Mirror, mirrorOf, type Session } from "../confluence/mirror.js";
import { assertReachable, isWithin, mirrorAbove } from "../confluence/mirrors.js";
import { moveByHand } from "../confluence/mirror-files.js";
import { comparePage } from "../confluence/page-comparison.js";
import { Publisher, PublishError, type PublishRequest } from "../confluence/publish.js";
import { ReplaceCanceller } from "../confluence/replace-cancel.js";
import { Replacer } from "../confluence/replace.js";
import { Pusher, type PushOptions } from "../confluence/push.js";
import { credentialsOn, siteOfAddress, siteOfDoc, siteOfFolder } from "../confluence/sessions.js";
import { forgetCredentials, listAccounts, parseCredentials, saveCredentials } from "../confluence/settings.js";
import { HttpError, requireString, SECURITY_HEADERS, sendJson } from "./http.js";
import type { ArrangedDocs } from "./arrange.js";
import { changedOriginals } from "./bulk-originals.js";
import { warn } from "./warnings.js";
import { folderSession, importedFolders, importPages, syncImportedFolder } from "./imported-folders.js";
import type { SyncProgress } from "../core/progress.js";
import type { Doc } from "../core/types.js";
import { DocStore } from "./store.js";
import { linkOriginal, originalInfo, openLinked, openOriginal, type OriginalContext, writeOriginal } from "./original.js";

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
  /** One for each site, so a token only ever goes to its own. */
  private readonly connections = new Map<string, Promise<Connection>>();

  constructor(
    private readonly store: DocStore,
    private readonly mirror: Mirror,
    private readonly channel: () => (value: SyncProgress | null) => void,
    private readonly arranged: ArrangedDocs,
  ) {
    this.links = new PageLinks(store.root);
  }

  /** The account for this doc, or for the open folder. `asked` is the site the reader chose, if any. */
  async status(path: string | null, asked: string | null, response: ServerResponse): Promise<void> {
    const sites = await connectedSites();
    const wanted = asked ?? (await this.siteFor(path));
    if (!wanted && sites.length > 1) return sendJson(response, 200, { connected: false, needsSite: true, sites });
    const connection = await this.current(wanted ?? sites[0] ?? null).catch((error: unknown) => {
      if (error instanceof PublishError && error.code === "wrong-site") return null; // The reader can connect that site now.
      throw error;
    });
    if (connection) return sendJson(response, 200, { connected: true, site: connection.site, personName: connection.person.displayName, sites });
    sendJson(response, 200, { connected: false, ...(wanted && !sites.includes(wanted) ? { wanted } : {}), sites });
  }

  /** Local knowledge only. `site` is null when the docs do not say, and `isFixed` means that no other one can be chosen. */
  async sites(path: string | null, response: ServerResponse): Promise<void> {
    const sites = await connectedSites();
    const mirror = await mirrorAbove(path === null ? this.store.root : await this.store.locate(path)).catch(ignoreDamage);
    const hasPage = path !== null && (await this.links.all())[path] !== undefined;
    sendJson(response, 200, { sites, site: (await this.siteFor(path)) ?? (sites.length === 1 ? sites[0] : null), isFixed: !!mirror || hasPage });
  }

  async connect(body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    const credentials = parseCredentials(requireString(body, "site"), requireString(body, "email"), requireString(body, "token"));
    const { client, person } = await ConfluenceClient.connect(credentials);
    await saveCredentials(credentials);
    this.connections.set(credentials.site, Promise.resolve(this.build({ client, person, site: credentials.site })));
    sendJson(response, 200, { connected: true, site: credentials.site, personName: person.displayName, sites: await connectedSites() });
  }

  async disconnect(body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    const removed = await forgetCredentials(typeof body["site"] === "string" ? body["site"] : null);
    if (removed) this.connections.delete(removed.site);
    sendJson(response, 200, { connected: false, removed: removed?.site ?? null });
  }

  async spaces(site: string | null, response: ServerResponse): Promise<void> {
    sendJson(response, 200, { spaces: await (await this.require(site)).client.spaces() });
  }

  async pages(spaceId: string, site: string | null, response: ServerResponse): Promise<void> {
    sendJson(response, 200, { pages: await (await this.require(site)).client.pages(spaceId) });
  }

  /** Local knowledge only, so the reader can show it on every doc without a request. */
  async page(path: string, response: ServerResponse): Promise<void> {
    const [doc, links] = await Promise.all([this.store.read(path), this.links.all()]);
    const link = links[path];
    const parent = findParent(path, links);
    sendJson(response, 200, {
      page: link ? { url: link.url, isCurrent: link.hash === doc.hash } : null,
      source: await originalInfo(this.store, doc),
      suggestedParent: parent ? { path: parent.path, pageId: parent.link.pageId, spaceId: parent.link.spaceId, site: parent.link.site } : null,
    });
  }

  async originals(query: URLSearchParams, response: ServerResponse): Promise<void> {
    // Send progress only to this dialog. Keep the latest path even when a slow file follows a fast one.
    const stream = response.req.headers.accept === "application/x-ndjson";
    let latest: { completed: number; total: number; path: string } | undefined;
    let timer: NodeJS.Timeout | undefined;
    function report() {
      clearTimeout(timer);
      timer = undefined;
      if (!latest || response.destroyed || response.writableNeedDrain) return;
      if (!response.headersSent) response.writeHead(200, {
        ...SECURITY_HEADERS, "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store",
      });
      response.write(JSON.stringify(latest) + "\n");
      latest = undefined;
    }
    const plan = await changedOriginals(this.store, query, (completed, total, path) => {
      if (response.destroyed) return false;
      if (!stream) return true;
      latest = { completed, total, path };
      if (completed === 0 || completed + 1 === total) report();
      else timer ??= setTimeout(report, 100);
      return true;
    }).finally(() => clearTimeout(timer));
    if (!plan || response.destroyed) return;
    if (response.headersSent) response.end(JSON.stringify(plan) + "\n");
    else sendJson(response, 200, plan);
  }

  private original(path: string, key: string): Promise<OriginalContext> {
    return openOriginal(this.store, path, key);
  }

  async linkOriginal(body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    const allowed = ["path", "baseHash", "url", "approval"];
    if (Object.keys(body).some((key) => !allowed.includes(key))) throw new HttpError(400, "Unexpected field for an original page.");
    const preview = await linkOriginal(this.store, {
      path: requireString(body, "path"),
      baseHash: requireString(body, "baseHash"),
      url: requireString(body, "url"),
      approval: body["approval"] === undefined ? undefined : requireString(body, "approval"),
    });
    sendJson(response, 200, preview);
  }

  async compare(path: string, mode: string, sourceKey: string | null, response: ServerResponse): Promise<void> {
    if (mode !== "update" && mode !== "replace") throw new HttpError(400, "Choose update or replace.");
    const context = sourceKey === null
      ? await openLinked(this.store, path, await this.requirePageOf(path))
      : await this.original(path, sourceKey);
    sendJson(response, 200, (await comparePage(context, mode)).comparison);
  }

  async originalPlan(path: string, key: string, cancel: boolean, changeAuthor: boolean, response: ServerResponse): Promise<void> {
    const { session: { client, person, site }, links, publisher } = await this.original(path, key);
    const plan = cancel
      ? await new ReplaceCanceller(client, person, site, links, publisher).plan(path)
      : await new Replacer(client, person, site, this.store, links, publisher).plan(path, { canDraw: true, changeAuthor });
    sendJson(response, 200, plan);
  }

  async sendOriginal(action: "update" | "replace" | "cancel", body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    const fields = {
      update: ["baseHash", "pictures", "overwrite", "comparison"],
      replace: ["approval", "pictures", "anyway", "changeAuthor", "comparison"],
      cancel: ["approval"],
    };
    const allowed = ["path", "sourceKey", ...fields[action]];
    if (Object.keys(body).some((field) => !allowed.includes(field))) throw new HttpError(400, "Unexpected field for an original page.");
    for (const flag of ["anyway", "changeAuthor"]) {
      if (body[flag] !== undefined && typeof body[flag] !== "boolean") throw new HttpError(400, `"${flag}" must be a boolean.`);
    }
    const path = requireString(body, "path");
    const context = await this.original(path, requireString(body, "sourceKey"));
    const { session: { client, person, site }, links, publisher } = context;
    const result = await writeOriginal<unknown>(context, this.mirror, async () => {
      if (action === "cancel") return new ReplaceCanceller(client, person, site, links, publisher).apply(path, requireString(body, "approval"));
      const pictures = parsePictures(body["pictures"]);
      const { reviewed } = await comparePage(context, action, requireString(body, "comparison"));
      if (action === "replace") {
        const options = { canDraw: true, isAnyway: body["anyway"] === true, changeAuthor: body["changeAuthor"] === true, pictures };
        return new Replacer(client, person, site, this.store, links, publisher).apply(path, requireString(body, "approval"), options);
      }
      return publisher.publish({
        path, baseHash: requireString(body, "baseHash"), pictures, reviewed, spaceId: null, parentId: null, pageId: null,
        overwrite: body["overwrite"] === undefined ? null : requireString(body, "overwrite"),
      });
    });
    sendJson(response, 200, result);
  }

  async publish(body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    const optional = (field: string): string | null => (body[field] === undefined || body[field] === null ? null : requireString(body, field));
    const path = requireString(body, "path");
    // `site` is the one whose spaces the reader chose from. A page that exists already stays on its own.
    const site = optional("site");
    await this.requireOrdinary(path, site);
    const session = await this.require(site, path);
    const request: PublishRequest = {
      path,
      spaceId: optional("spaceId"),
      parentId: optional("parentId"),
      pageId: null,
      baseHash: requireString(body, "baseHash"),
      pictures: parsePictures(body["pictures"]),
      overwrite: optional("overwrite"),
    };
    if (body["comparison"] !== undefined) {
      const context = await openLinked(this.store, path, session);
      request.reviewed = (await comparePage(context, "update", requireString(body, "comparison"))).reviewed;
    }
    const place = await this.placeInMirror(request.path);
    sendJson(response, 200, place ? await place.mirror.publish({ ...request, path: place.path }, session) : await session.publisher.publish(request));
  }

  /** What a fresh page in place of this doc's page would mean. Changes nothing. */
  async replacePlan(path: string, response: ServerResponse, changeAuthor = false): Promise<void> {
    const place = await this.placeInMirror(path);
    const session = await this.requirePageOf(path);
    const options = { canDraw: true, changeAuthor };
    const plan = place ? await place.mirror.replacePlan(place.path, options, session) : await this.replacer(session).plan(path, options);
    sendJson(response, 200, { ...plan, path });
  }

  async replace(body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    const [path, approval] = [requireString(body, "path"), requireString(body, "approval")];
    const place = await this.placeInMirror(path);
    const session = await this.requirePageOf(path);
    const review = body["comparison"] === undefined ? null :
      await comparePage(await openLinked(this.store, path, session), "replace", requireString(body, "comparison"));
    const options = {
      canDraw: true, isAnyway: body["anyway"] === true, changeAuthor: body["changeAuthor"] === true,
      pictures: parsePictures(body["pictures"]), reviewedFiles: review?.reviewed.files,
    };
    const result = place ? await place.mirror.replace(place.path, approval, options, session) : await this.replacer(session).apply(path, approval, options);
    sendJson(response, 200, { ...result, path });
  }

  /** What dropping a half-made new page would do. Changes nothing. */
  async cancelPlan(path: string, response: ServerResponse): Promise<void> {
    const place = await this.placeInMirror(path);
    const session = await this.requirePageOf(path);
    const plan = place ? await place.mirror.cancelPlan(place.path, session) : await this.canceller(session).plan(path);
    sendJson(response, 200, { ...plan, path });
  }

  async cancelReplace(body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    const [path, approval] = [requireString(body, "path"), requireString(body, "approval")];
    const place = await this.placeInMirror(path);
    const session = await this.requirePageOf(path);
    const result = place ? await place.mirror.cancelReplace(place.path, approval, session) : await this.canceller(session).apply(path, approval);
    sendJson(response, 200, { ...result, path });
  }

  private canceller({ client, person, site, publisher }: Session & Connection): ReplaceCanceller {
    return new ReplaceCanceller(client, person, site, this.links, publisher);
  }

  /** Even an older open tab must use the reviewed source routes on a new import. */
  private async requireOrdinary(path: string, site?: string | null): Promise<void> {
    const source = (await new PageLinks(this.store.root, "sources").all())[path];
    if (source) {
      if (site && site !== source.site) throw new PublishError("wrong-site", "Connect to the site where you copied this page.");
      throw new PublishError("source-changed", "Open the document in My docs and review the original page first.");
    }
  }

  private async requirePageOf(path: string): Promise<Session & Connection> {
    await this.requireOrdinary(path);
    try {
      return await this.require(null, path);
    } catch (error: unknown) {
      if (!(error instanceof HttpError) || error.code !== "needs-site") throw error;
      throw new PublishError("new-page", "This doc has no page in Confluence yet.");
    }
  }

  private replacer({ client, person, site, publisher }: Session & Connection): Replacer {
    return new Replacer(client, person, site, this.store, this.links, publisher);
  }

  /** Shows the saved pictures of draw.io diagrams. Reading and saving a doc must work without them. */
  async withDrawings(doc: Doc): Promise<Doc> {
    try {
      const links = new PageLinks(this.store.root, "inclusive");
      return await withDrawings(doc, (await links.all())[doc.path], (link) => links.originals(link), this.store);
    } catch (error: unknown) {
      warn("drawings", error);
      return doc;
    }
  }

  /** Moves a doc and the docs under it. */
  move(from: string, to: string): Promise<Doc> {
    return this.arranged.follow(from, () => moveByHand(this.store, this.links, from, to));
  }

  /** Where the item is now. */
  arrange(item: string, into: string, order: string[]): Promise<string> {
    return this.arranged.place(this.links, item, into, order);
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

  /** Copies pages here. Without a page, the connected person's own space. An address says itself which site it is on. */
  async import(body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    if (Object.keys(body).some((key) => key !== "page" && key !== "site")) throw new HttpError(400, "Unexpected field for an import.");
    const input = body["page"] === null ? null : requireString(body, "page");
    const asked = siteIn(body);
    const site = siteOfAddress(input ?? "");
    const folder = input && site && "folderId" in parsePageLink(input, site);
    if (folder && asked && asked !== site) throw new HttpError(400, "The folder belongs to a different site.");
    const session = folder ? await folderSession(site) : await this.require(site ?? asked);
    if (input === null && (await mirrorAbove(this.store.root))) {
      throw new PublishError("mirrored", "Your personal space is already copied here. Sync it instead.");
    }
    const page = input ?? await personalSpaceLink(session.client, session.site);
    sendJson(response, 200, await importPages(this.store, session, page, this.channel()));
  }

  async importedFolders(response: ServerResponse): Promise<void> {
    sendJson(response, 200, { folders: await importedFolders(this.store) });
  }

  async syncImportedFolder(body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    sendJson(response, 200, await syncImportedFolder(this.store, body, this.channel()));
  }

  async pushPlan(spaceId: string | null, site: string | null, response: ServerResponse): Promise<void> {
    const session = await this.require(site);
    const options: PushOptions = { spaceId: spaceId || null, canDraw: true };
    sendJson(response, 200, (await this.hasMirror()) ? await this.mirror.plan(options, session) : await session.pusher.plan(options));
  }

  async push(body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    const session = await this.require(siteIn(body));
    const pictures = picturesByPath(body["pictures"]);
    const spaceId = typeof body["spaceId"] === "string" ? body["spaceId"] : "";
    const [approval, options] = [requireString(body, "approval"), { spaceId: spaceId || null, canDraw: true }];
    sendJson(response, 200, (await this.hasMirror()) ? await this.mirror.push(approval, options, pictures, session) : await session.pusher.apply(approval, options, pictures));
  }

  /** A bulk request must name its scope. It can never fall back to pushing the surrounding docs folder. */
  async bulk(body: Record<string, unknown>, response: ServerResponse, apply: boolean): Promise<void> {
    const fields = apply ? ["folder", "approval", "pictures"] : ["folder"];
    if (Object.keys(body).some((key) => !fields.includes(key))) throw new HttpError(400, "Bulk sync only works in your personal space.");
    const folder = body["folder"] === null ? null : requireString(body, "folder");
    const record = await this.mirror.record();
    if (!record?.isReady) throw new PublishError("no-mirror", "Copy your personal space before using Bulk sync.");
    if (folder !== null && !folder.startsWith(record.folder + "/")) throw new HttpError(400, "Choose a folder in your personal space.");
    const scope = folder === null ? null : folder.slice(record.folder.length + 1);
    const options = { spaceId: record.spaceId, canDraw: true, scope };
    const session = await this.require(record.site);
    const answer = apply
      ? await this.mirror.push(requireString(body, "approval"), options, picturesByPath(body["pictures"]), session)
      : await this.mirror.plan(options, session);
    sendJson(response, 200, answer);
  }

  /** The file has already moved, so a problem with its page link must not look like a failed move. */
  async updateLinks(change: (links: PageLinks) => Promise<void>): Promise<void> {
    try {
      await change(this.links);
    } catch (error: unknown) {
      warn("link", error);
    }
  }

  /** Null when the docs do not say. While the settings are damaged, the folder still opens. */
  private siteFor(path: string | null): Promise<string | null> {
    return (path === null ? siteOfFolder(this.store.root) : siteOfDoc(this.store, path)).catch(ignoreDamage);
  }

  private async current(site: string | null): Promise<Connection | null> {
    if (site === null) return null;
    // Check the saved login once per Confluence operation. A different account can have the same site.
    const credentials = await credentialsOn(site);
    if (!credentials) {
      this.connections.delete(site);
      return null;
    }
    const known = this.connections.get(site);
    if (known && (await known).client.usesCredentials(credentials)) return known;
    const opening = ConfluenceClient.connect(credentials).then((session) => this.build({ ...session, site }));
    this.connections.set(site, opening);
    // Keep a failed login from blocking a later attempt.
    opening.catch(() => {
      if (this.connections.get(site) === opening) this.connections.delete(site);
    });
    return opening;
  }

  private build({ client, person, site }: Session): Connection {
    const publisher = new Publisher(client, person, site, this.store, this.links);
    return { client, person, site, publisher, pusher: new Pusher(client, site, this.store, this.links, publisher) };
  }

  /** After a token was refused, the next request reads the tokens again. "galley connect" may have saved a new one. */
  forgetRefused(error: unknown): void {
    if (error instanceof ConfluenceError && error.code === "not-connected") this.connections.clear();
  }

  /**
   * The account of the site that was asked for, or else of the one the doc or the open folder belongs to. When neither says
   * and several are connected, the reader has to: a default could put a doc on the site of the wrong company.
   */
  async require(asked: string | null = null, path: string | null = null): Promise<Session & Connection> {
    const sites = await connectedSites();
    const site = asked ?? (await this.siteFor(path));
    if (!site && sites.length > 1) throw new HttpError(409, `You are connected to ${sites.join(" and ")}. Choose which one this is for.`, "needs-site", sites);
    const connection = await this.current(site ?? sites[0] ?? null);
    if (!connection) throw new HttpError(409, "Connect to Confluence first.", "not-connected");
    return connection;
  }
}

const connectedSites = async (): Promise<string[]> => (await listAccounts()).map(({ site }) => site);

function siteIn(body: Record<string, unknown>): string | null {
  return body["site"] === undefined || body["site"] === null ? null : requireString(body, "site");
}

function ignoreDamage(error: unknown): null {
  if (error instanceof PublishError && error.code === "damaged") return null;
  throw error;
}

function picturesByPath(value: unknown) {
  const entries = value ?? {};
  if (typeof entries !== "object" || Array.isArray(entries)) throw new HttpError(400, '"pictures" must be an object.');
  return new Map(Object.entries(entries).map(([path, drawn]) => [path, parsePictures(drawn)] as const));
}

function parsePictures(value: unknown): Map<number, Uint8Array<ArrayBuffer>> {
  if (value === undefined) return new Map();
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new HttpError(400, '"pictures" must be an object.');
  return new Map(
    Object.entries(value).map(([index, data]) => {
      if (!/^[1-9]\d*$/.test(index) || !Number.isSafeInteger(Number(index))) throw new HttpError(400, "Invalid picture number.");
      const content = typeof data === "string" ? Buffer.from(data, "base64") : Buffer.alloc(0);
      const isPng = content.subarray(0, 8).toString("hex") === PNG_SIGNATURE;
      if (!isPng || content.length > MAX_PICTURE_BYTES) throw new HttpError(400, `Picture ${index} must be a PNG under 10 MB.`);
      return [Number(index), new Uint8Array(content)];
    }),
  );
}
