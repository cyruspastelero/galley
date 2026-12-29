/** The few Confluence Cloud REST calls Galley makes, as the person whose API token it is. */
import type { AdfDoc, AdfNode } from "./adf.js";
import type { Pace } from "./pace.js";

export interface Credentials {
  /** For example "acme.atlassian.net". */
  site: string;
  email: string;
  token: string;
}
export interface Person {
  accountId: string;
  displayName: string;
}
export interface Account {
  /** Null when it is hidden. */
  name: string | null;
  /** True when Confluence says that an app, not a person, has this account. */
  isApp: boolean;
}
export interface Space {
  id: string;
  key: string;
  name: string;
}
export interface PageRef {
  id: string;
  title: string;
}
export interface Page extends PageRef {
  spaceId: string;
  authorId: string;
  /** Null when Confluence does not say. */
  ownerId: string | null;
  parentId: string | null;
  version: number;
  url: string;
}
export interface PlacedPage extends PageRef {
  /** Empty at the top of its space. */
  parentId: string;
  /** "page", "folder", or something else that can have pages under it, such as "whiteboard". */
  parentType: string;
  /** Its place among the others under the same parent. */
  position: number | null;
}
interface Owner {
  accountId: string;
  /** Their personal space. Empty when they have none. */
  spaceId: string;
}
interface TrashChecks {
  /** Verify the page that stays before the final read of the page going to the trash. */
  checkRemaining?: (copy: Page | null) => Promise<void>;
  beforeDelete?: (current: Page) => Promise<void>;
  /** Only a one-page replacement can have a separately approved change of creator. */
  replacement?: { originalAuthor: string; accountId: string; copyId: string };
}
export interface ChildRef extends PageRef {
  /** "page", "folder", or something Galley does not read, such as "whiteboard". */
  type: string;
}
export interface Attachment {
  id: string;
  /** What page bodies call the file. */
  fileId: string;
  name: string;
  version: number;
  /** In bytes. Null when Confluence does not say. */
  size: number | null;
  /** What somebody wrote about the file. Empty for nothing. */
  note: string;
}
export interface PageProperty {
  id: string;
  key: string;
  value: unknown;
  version: number;
}
export interface ClassificationLevel {
  id: string;
  name: string;
}
export interface Label {
  prefix: string;
  name: string;
}
export interface CommentRef {
  id: string;
  version: number;
}
export interface PageInput {
  title: string;
  /** Atlassian Document Format, as a JSON string. */
  body: string;
}

export class ConfluenceError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ConfluenceError";
  }

  /** A token that is not accepted any more is the same to the reader as none: they have to connect. */
  get code(): "not-connected" | "confluence" {
    return this.status === 401 ? "not-connected" : "confluence";
  }
}

const PAGE_SIZE = 250;
const MAX_LIST_PAGES = 20;
const TIMEOUT_MS = 30_000;
export const MAX_FILE_BYTES = 50 * 1024 * 1024;

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};
}
function text(source: Json, field: string): string {
  const value = source[field];
  if (typeof value !== "string") throw new ConfluenceError(502, `Confluence sent an answer without "${field}".`);
  return value;
}

function versionOf(data: Json): number {
  const version = asRecord(data["version"])["number"];
  if (typeof version !== "number") throw new ConfluenceError(502, 'Confluence sent a page without a "version".');
  return version;
}

/** Preserve unknown Confluence blocks, but never mistake a broken response for an empty page. */
function isNode(value: unknown): value is AdfNode {
  const { type, text, marks, attrs, content } = asRecord(value);
  if (typeof type !== "string" || (type === "text" && typeof text !== "string")) return false;
  if (text !== undefined && typeof text !== "string") return false;
  if (attrs !== undefined && attrs !== asRecord(attrs)) return false;
  if (marks !== undefined && (!Array.isArray(marks) || !marks.every((mark) => typeof asRecord(mark)["type"] === "string"))) return false;
  return content === undefined || (Array.isArray(content) && content.every(isNode));
}

function isDocument(value: unknown): value is AdfDoc {
  const doc = asRecord(value);
  return doc["type"] === "doc" && doc["version"] === 1 && Array.isArray(doc["content"]) && doc["content"].every(isNode);
}
function toPlaced(data: Json): PlacedPage {
  const { parentId, parentType, position } = data;
  return {
    id: text(data, "id"),
    title: text(data, "title"),
    parentId: typeof parentId === "string" ? parentId : "",
    parentType: typeof parentType === "string" ? parentType : "page",
    position: typeof position === "number" ? position : null,
  };
}

function toAttachment(item: Json): Attachment {
  const { fileSize, comment } = item;
  return {
    id: text(item, "id"),
    name: text(item, "title"),
    fileId: text(item, "fileId"),
    version: versionOf(item),
    size: typeof fileSize === "number" ? fileSize : null,
    note: typeof comment === "string" ? comment : "",
  };
}

/** Accepts "acme", "acme.atlassian.net" or a page address. Only Atlassian's own hosts, so the token goes nowhere else. */
export function parseSite(input: string): string | null {
  const trimmed = input.trim();
  const address = /^[a-z0-9-]+$/i.test(trimmed) ? `https://${trimmed}.atlassian.net` : /^https:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  if (!URL.canParse(address)) return null;
  const { hostname } = new URL(address);
  return /^[a-z0-9-]+\.atlassian\.net$/.test(hostname) ? hostname : null;
}

function isAtlassianHost({ protocol, hostname }: URL): boolean {
  return protocol === "https:" && /\.(atlassian\.com|atlassian\.net)$/.test(hostname);
}

function explain(status: number): string {
  if (status === 401) return "Confluence did not accept the email and API token. Connect again with a current token.";
  if (status === 403) return "Your Confluence account is not allowed to do that here.";
  if (status === 404) return "Confluence could not find that, or your account cannot see it.";
  if (status === 409) return "The page changed in Confluence at the same moment. Try again.";
  if (status === 413) return "The document is too large for Confluence. The limit is 5 MB.";
  if (status === 429) return "Confluence is limiting requests. Wait a minute and try again.";
  return `Confluence answered ${status}.`;
}

/** Error responses can echo page content. Only the status is safe to show. */
async function rejectResponse(response: Response): Promise<never> {
  const error = new ConfluenceError(response.status, explain(response.status));
  await response.body?.cancel().catch(() => { throw error; });
  throw error;
}

async function readJson(response: Response): Promise<Json> {
  try {
    return asRecord(await response.json());
  } catch {
    throw new ConfluenceError(502, "Confluence sent an unreadable response.");
  }
}

async function readFile(response: Response): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.ok || !response.body) return rejectResponse(response);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_FILE_BYTES) throw new ConfluenceError(413, "The file is over 50 MB.");
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

function whyNotOwn({ spaceId, authorId }: Pick<Page, "spaceId" | "authorId">, owner: Owner): string {
  if (!owner.spaceId || spaceId !== owner.spaceId) return "Galley only deletes pages in your personal space, and this one is somewhere else.";
  return owner.accountId && authorId === owner.accountId ? "" : "Galley only deletes pages you created, and you did not create this one.";
}

const attachmentsPath = (pageId: string): string => `/wiki/api/v2/pages/${encodeURIComponent(pageId)}/attachments?status=current&limit=${PAGE_SIZE}`;

export class ConfluenceClient {
  /** `base` is replaced in tests. */
  constructor(
    private readonly credentials: Credentials,
    private readonly base = `https://${credentials.site}`,
    private readonly gateway = "https://api.atlassian.com",
    private readonly isFileHost = isAtlassianHost,
    /** Makes reading wait when Confluence limits requests. Without it, the reader gets to know at once. */
    private readonly pace: Pace | null = null,
  ) {}

  /** The CLI or another app window can replace the login while this client is still connected. */
  usesCredentials({ site, email, token }: Credentials): boolean {
    return this.credentials.site === site && this.credentials.email === email && this.credentials.token === token;
  }

  /** Tokens limited to scopes are refused on the site itself and only work through Atlassian's gateway. */
  static async connect(credentials: Credentials, pace: Pace | null = null): Promise<{ client: ConfluenceClient; person: Person }> {
    const direct = new ConfluenceClient(credentials, undefined, undefined, undefined, pace);
    try {
      return { client: direct, person: await direct.me() };
    } catch (error: unknown) {
      if (!(error instanceof ConfluenceError) || (error.status !== 401 && error.status !== 403)) throw error;
      const client = await direct.throughGateway();
      return { client, person: await client.me() };
    }
  }

  private async throughGateway(): Promise<ConfluenceClient> {
    const response = await fetch(`${this.base}/_edge/tenant_info`, { redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
    const cloudId = response.ok ? (await readJson(response))["cloudId"] : undefined;
    if (typeof cloudId !== "string") throw new ConfluenceError(401, explain(401));
    return new ConfluenceClient(this.credentials, `${this.gateway}/ex/confluence/${encodeURIComponent(cloudId)}`, undefined, undefined, this.pace);
  }

  async me(): Promise<Person> {
    const data = await this.call("GET", "/wiki/rest/api/user/current");
    if (data["type"] === "anonymous") throw new ConfluenceError(401, explain(401));
    return { accountId: text(data, "accountId"), displayName: text(data, "displayName") };
  }

  /** The key of the connected person's own space. Null when they have none. */
  async personalSpace(): Promise<string | null> {
    const data = await this.call("GET", "/wiki/rest/api/user/current?expand=personalSpace");
    const key = asRecord(data["personalSpace"])["key"];
    return typeof key === "string" ? key : null;
  }

  async spaces(): Promise<Space[]> {
    const items = await this.list(`/wiki/api/v2/spaces?status=current&limit=${PAGE_SIZE}`);
    return items
      .map((item) => ({ id: text(item, "id"), key: text(item, "key"), name: text(item, "name") }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async pages(spaceId: string): Promise<PageRef[]> {
    const items = await this.list(`/wiki/api/v2/spaces/${encodeURIComponent(spaceId)}/pages?status=current&sort=title&limit=${PAGE_SIZE}`);
    return items.map((item) => ({ id: text(item, "id"), title: text(item, "title") }));
  }

  /** Confluence allows one page with a given title in a space. */
  async pageByTitle(spaceId: string, title: string): Promise<Page | null> {
    const [page] = await this.list(`/wiki/api/v2/spaces/${encodeURIComponent(spaceId)}/pages?status=current&title=${encodeURIComponent(title)}`);
    return page ? this.toPage(page) : null;
  }

  /** Null when the page is gone or in the trash. */
  async page(id: string): Promise<Page | null> {
    try {
      const data = await this.call("GET", `/wiki/api/v2/pages/${encodeURIComponent(id)}`);
      return data["status"] === "current" ? this.toPage(data) : null;
    } catch (error: unknown) {
      if (error instanceof ConfluenceError && error.status === 404) return null;
      throw error;
    }
  }

  /**
   * Where a page is now, whatever its status: "current", "archived" or "trashed". Null when Confluence does not say. That
   * can mean the page is gone, but also that this account may not see it.
   */
  async pageStatus(id: string): Promise<{ status: string; spaceId: string } | null> {
    const statuses = ["current", "archived", "trashed", "deleted"].map((status) => `status=${status}`).join("&");
    try {
      const data = await this.call("GET", `/wiki/api/v2/pages/${encodeURIComponent(id)}?${statuses}`);
      if (text(data, "id") !== id) throw new ConfluenceError(502, "Confluence answered about another page.");
      return { status: text(data, "status"), spaceId: text(data, "spaceId") };
    } catch (error: unknown) {
      if (error instanceof ConfluenceError && error.status === 404) return null;
      throw error;
    }
  }

  /** Every page of a space with its version and place. Fails rather than leave some out without saying so. */
  async spacePages(spaceId: string, onBatch?: (count: number) => void): Promise<(PlacedPage & { version: number; changedAt?: string })[]> {
    const items = await this.list(`/wiki/api/v2/spaces/${encodeURIComponent(spaceId)}/pages?status=current&limit=${PAGE_SIZE}`, true, onBatch);
    return items
      .filter((item) => item["status"] === "current")
      .map((item) => {
        const changedAt = asRecord(item["version"])["createdAt"];
        return { ...toPlaced(item), version: versionOf(item), ...(typeof changedAt === "string" ? { changedAt } : {}) };
      });
  }

  /** Everything under a page, folders and whiteboards too. Confluence looks at most ten levels down. */
  async descendants(pageId: string, onBatch?: (count: number) => void): Promise<(PlacedPage & { type: string })[]> {
    const items = await this.list(`/wiki/api/v2/pages/${encodeURIComponent(pageId)}/descendants?depth=10&limit=${PAGE_SIZE}`, true, onBatch);
    const types = new Map(items.map((item) => [item["id"], text(item, "type")]));
    return items
      .filter((item) => item["status"] === "current")
      .map((item) => ({
        ...toPlaced({ ...item, position: item["childPosition"], parentType: types.get(item["parentId"]) }),
        type: text(item, "type"),
      }));
  }

  /** A folder, or another kind of content that has pages under it. Null when it is gone or hidden from this account. */
  async container(type: string, id: string, expectedSpace?: string): Promise<PlacedPage | null> {
    if (!/^[a-z]+$/.test(type)) throw new ConfluenceError(502, "Confluence sent a kind of content Galley does not know.");
    try {
      const data = await this.call("GET", `/wiki/api/v2/${type}s/${encodeURIComponent(id)}`);
      if (data["id"] !== id) throw new ConfluenceError(502, "Confluence answered about another container.");
      if (expectedSpace !== undefined && (data["spaceId"] !== expectedSpace || data["status"] !== "current" || data["type"] !== type)) return null;
      return toPlaced(data);
    } catch (error: unknown) {
      if (error instanceof ConfluenceError && error.status === 404) return null;
      throw error;
    }
  }

  async spaceByKey(key: string): Promise<Space | null> {
    const items = await this.list(`/wiki/api/v2/spaces?keys=${encodeURIComponent(key)}`);
    const space = items.find((item) => item["key"] === key);
    return space ? { id: text(space, "id"), key, name: text(space, "name") } : null;
  }

  /** The page body as Atlassian Document Format. */
  async body(id: string): Promise<{ page: Page; body: AdfDoc }> {
    const data = await this.call("GET", `/wiki/api/v2/pages/${encodeURIComponent(id)}?body-format=atlas_doc_format`);
    if (data["status"] !== "current") throw new ConfluenceError(404, "The page is no longer in its space.");
    const page = this.toPage(data);
    if (page.id !== id) throw new ConfluenceError(502, "Confluence answered about another page.");
    const source = text(asRecord(asRecord(data["body"])["atlas_doc_format"]), "value");
    const unreadable = new ConfluenceError(502, "Confluence sent a page without a readable document body.");
    let body: unknown;
    try {
      body = JSON.parse(source);
    } catch {
      throw unreadable;
    }
    if (!isDocument(body)) throw unreadable;
    return { page, body };
  }

  async children(parent: "pages" | "folders", id: string, complete = false): Promise<ChildRef[]> {
    const items = await this.list(`/wiki/api/v2/${parent}/${encodeURIComponent(id)}/direct-children?limit=${PAGE_SIZE}`, complete);
    return items
      .filter((item) => item["status"] === "current")
      .map((item) => ({ id: text(item, "id"), title: text(item, "title"), type: text(item, "type") }));
  }

  async space(id: string): Promise<{ name: string; homePageId: string | null }> {
    const data = await this.call("GET", `/wiki/api/v2/spaces/${encodeURIComponent(id)}`);
    return { name: text(data, "name"), homePageId: typeof data["homepageId"] === "string" ? data["homepageId"] : null };
  }

  /** Pages at the top of a space: usually its home page, and any that were put beside it. */
  async topPages(spaceKey: string): Promise<PageRef[]> {
    const [space] = await this.list(`/wiki/api/v2/spaces?keys=${encodeURIComponent(spaceKey)}`);
    if (!space) return [];
    const items = await this.list(`/wiki/api/v2/spaces/${encodeURIComponent(text(space, "id"))}/pages?depth=root&status=current&limit=${PAGE_SIZE}`);
    const pages = items.map((item) => ({ id: text(item, "id"), title: text(item, "title") }));
    return pages.sort((a, b) => Number(b.id === space["homepageId"]) - Number(a.id === space["homepageId"]));
  }

  /** Puts the page, and the pages under it, below another page, or right after one that is not at the top of its space. */
  async movePage(id: string, target: string, position: "append" | "after" = "append"): Promise<void> {
    await this.call("PUT", `/wiki/rest/api/content/${encodeURIComponent(id)}/move/${position}/${encodeURIComponent(target)}`);
  }

  /** Account ids of everybody Confluence lists on a page, or who wrote a version of it. */
  async contributors(id: string): Promise<string[]> {
    const path = `/wiki/api/v2/pages/${encodeURIComponent(id)}`;
    const data = await this.call("GET", `${path}?include-collaborators=true`);
    if (!Array.isArray(data["collaborators"])) throw new ConfluenceError(502, "Confluence did not say who is listed on the page.");
    const versions = await this.list(`${path}/versions?limit=${PAGE_SIZE}`, true);
    const ids = [data["authorId"], ...data["collaborators"].map((item) => asRecord(item)["accountId"]), ...versions.map((item) => item["authorId"])];
    return [...new Set(ids.filter((item) => typeof item === "string"))];
  }

  /** Null when the account is gone, or its name is hidden. */
  async displayName(accountId: string): Promise<string | null> {
    return (await this.account(accountId))?.name ?? null;
  }

  /** Null when the account is gone, or closed to the connected person. */
  async account(accountId: string): Promise<Account | null> {
    try {
      const { displayName, accountType } = await this.call("GET", `/wiki/rest/api/user?accountId=${encodeURIComponent(accountId)}`);
      return { name: typeof displayName === "string" && displayName ? displayName : null, isApp: accountType === "app" };
    } catch (error: unknown) {
      if (error instanceof ConfluenceError && (error.status === 404 || error.status === 403)) return null;
      throw error;
    }
  }

  /** "OPEN" when everybody who can see the space can see and edit the page. */
  async restrictionState(id: string, type = "page"): Promise<string> {
    if (!/^[a-z]+$/.test(type)) throw new ConfluenceError(502, "Confluence sent a kind of content Galley does not know.");
    return text(await this.call("GET", `/wiki/api/v2/${type}s/${encodeURIComponent(id)}/restriction-state`), "state");
  }

  /** Everything above a page, from the top of the space down. */
  async ancestors(type: string, id: string): Promise<{ id: string; type: string }[]> {
    if (!/^[a-z]+$/.test(type)) throw new ConfluenceError(502, "Confluence sent a kind of content Galley does not know.");
    const items = await this.list(`/wiki/api/v2/${type}s/${encodeURIComponent(id)}/ancestors?limit=${PAGE_SIZE}`);
    const found = items.map((item) => ({ id: text(item, "id"), type: text(item, "type") }));
    // This list has no next page. The rest is above the highest one.
    return found.length < PAGE_SIZE ? found : [...(await this.ancestors(found[0]!.type, found[0]!.id)), ...found];
  }

  /** Preview only. A push always requires the connected person to be the creator. */
  async whyNotDelete(page: Pick<Page, "spaceId" | "authorId">, replacingAs?: string): Promise<string> {
    const owner = await this.owner();
    if (replacingAs && page.authorId && replacingAs === owner.accountId && owner.spaceId && page.spaceId === owner.spaceId) return "";
    return whyNotOwn(page, owner);
  }

  private async owner(): Promise<Owner> {
    const [{ accountId }, key] = [await this.me(), await this.personalSpace()];
    const spaces = key ? await this.list(`/wiki/api/v2/spaces?keys=${encodeURIComponent(key)}`) : [];
    const own = spaces.find((space) => space["key"] === key);
    return { accountId, spaceId: own ? text(own, "id") : "" };
  }

  /**
   * The only call that deletes a page. It checks for itself, so no caller can skip the rule, and reads the page last, right
   * before deleting it. `leaving` are pages that may still be listed under this one, but are on their way out.
   * Confluence keeps the page in the trash of its space, where it can be restored.
   */
  async trashPage({ id, version }: Pick<Page, "id" | "version">, leaving: ReadonlySet<string>, checks: TrashChecks = {}): Promise<void> {
    const owner = await this.owner();
    const staying = (await this.page(id)) ? (await this.children("pages", id)).filter((child) => !leaving.has(child.id)) : [];
    const change = checks.replacement;
    const copy = change ? await this.page(change.copyId) : null;
    if (change) {
      if (!copy || copy.id !== change.copyId || copy.id === id || !owner.accountId || change.accountId !== owner.accountId ||
          copy.authorId !== owner.accountId || !owner.spaceId || copy.spaceId !== owner.spaceId) {
        throw new ConfluenceError(409, "The new page could not be verified in your personal space. The old page was kept.");
      }
    }
    await checks.checkRemaining?.(copy);
    const page = await this.page(id);
    if (!page) return;
    if (change && (!change.originalAuthor || page.authorId !== change.originalAuthor || page.spaceId !== owner.spaceId)) {
      throw new ConfluenceError(409, "The creator or space of the old page changed. Review the replacement again.");
    }
    const reason =
      (!change && whyNotOwn(page, owner)) ||
      (page.id === id && page.version === version ? "" : "Someone edited this page during the push, so it was not deleted.") ||
      (staying.length ? `It was not deleted, because these pages are now under it: ${staying.map(({ title }) => title).join(", ")}.` : "");
    if (reason) throw new ConfluenceError(409, reason);
    await checks.beforeDelete?.(page);
    const response = await this.request("DELETE", `/wiki/api/v2/pages/${encodeURIComponent(id)}`);
    if (!response.ok) return rejectResponse(response);
  }

  /** Without a parent, Confluence puts the page under the home page of the space, unless it `isTopLevel`. */
  async createPage(spaceId: string, parentId: string | null, { title, body }: PageInput, isTopLevel = false): Promise<Page> {
    const data = await this.call("POST", `/wiki/api/v2/pages${isTopLevel ? "?root-level=true" : ""}`, {
      spaceId,
      status: "current",
      title,
      ...(parentId ? { parentId } : {}),
      body: { representation: "atlas_doc_format", value: body },
    });
    return this.toPage(data);
  }

  async updatePage(page: Page, { title, body }: PageInput): Promise<Page> {
    const data = await this.call("PUT", `/wiki/api/v2/pages/${encodeURIComponent(page.id)}`, {
      id: page.id,
      status: "current",
      title,
      body: { representation: "atlas_doc_format", value: body },
      version: { number: page.version + 1 },
    });
    return this.toPage(data);
  }

  /** Adds the file, or a new version of it when the page already has one with that name. */
  async upload(pageId: string, name: string, type: string, content: Uint8Array<ArrayBuffer>, note = ""): Promise<void> {
    const form = new FormData();
    form.append("file", new Blob([content], { type }), name);
    form.append("minorEdit", "true");
    if (note) form.append("comment", note);
    await this.call("PUT", `/wiki/rest/api/content/${encodeURIComponent(pageId)}/child/attachment`, form);
  }

  /** File ids by file name. Page bodies refer to a picture by this id, not by its attachment id. */
  async fileIds(pageId: string): Promise<Map<string, string>> {
    return new Map((await this.attachments(pageId)).map(({ name, fileId }) => [name, fileId]));
  }

  async attachments(pageId: string): Promise<Attachment[]> {
    return (await this.list(attachmentsPath(pageId))).map(toAttachment);
  }

  /** Fails rather than leave some out without saying so. */
  async allAttachments(pageId: string): Promise<Attachment[]> {
    return (await this.list(attachmentsPath(pageId), true)).map(toAttachment);
  }

  async properties(pageId: string): Promise<PageProperty[]> {
    const items = await this.list(`/wiki/api/v2/pages/${encodeURIComponent(pageId)}/properties?limit=${PAGE_SIZE}`, true);
    return items.map((item) => ({ id: text(item, "id"), key: text(item, "key"), value: item["value"], version: versionOf(item) }));
  }

  /** `before` is the property with this key that the page has already. */
  async setProperty(pageId: string, key: string, value: unknown, before?: PageProperty): Promise<void> {
    const path = `/wiki/api/v2/pages/${encodeURIComponent(pageId)}/properties`;
    if (before) await this.call("PUT", `${path}/${encodeURIComponent(before.id)}`, { key, value, version: { number: before.version + 1 } });
    else await this.call("POST", path, { key, value });
  }

  async labels(pageId: string): Promise<Label[]> {
    const items = await this.list(`/wiki/api/v2/pages/${encodeURIComponent(pageId)}/labels?limit=${PAGE_SIZE}`, true);
    return items.map((item) => ({ prefix: text(item, "prefix"), name: text(item, "name") }));
  }

  async addLabels(pageId: string, labels: readonly Label[]): Promise<void> {
    await this.call("POST", `/wiki/rest/api/content/${encodeURIComponent(pageId)}/label`, labels);
  }

  /** The comments on a page, without their answers. */
  comments(kind: "footer" | "inline", pageId: string): Promise<CommentRef[]> {
    return this.commentsAt(`/wiki/api/v2/pages/${encodeURIComponent(pageId)}/${kind}-comments?limit=${PAGE_SIZE}`);
  }

  /** Right under a comment. */
  answers(kind: "footer" | "inline", commentId: string): Promise<CommentRef[]> {
    return this.commentsAt(`/wiki/api/v2/${kind}-comments/${encodeURIComponent(commentId)}/children?limit=${PAGE_SIZE}`);
  }

  private async commentsAt(path: string): Promise<CommentRef[]> {
    return (await this.list(path, true)).map((item) => ({ id: text(item, "id"), version: versionOf(item) }));
  }

  /** The data classification of a page. Null when it has none, or the site does not use them. */
  async classification(pageId: string): Promise<ClassificationLevel | null> {
    return this.levelAt(`/wiki/api/v2/pages/${encodeURIComponent(pageId)}/classification-level`);
  }

  /** What a new page in a space gets. */
  async defaultClassification(spaceId: string): Promise<ClassificationLevel | null> {
    return this.levelAt(`/wiki/api/v2/spaces/${encodeURIComponent(spaceId)}/classification-level/default`);
  }

  private async levelAt(path: string): Promise<ClassificationLevel | null> {
    try {
      const level = await this.call("GET", path);
      return { id: text(level, "id"), name: text(level, "name") };
    } catch (error: unknown) {
      if (error instanceof ConfluenceError && error.status === 404) return null;
      throw error;
    }
  }

  async classify(pageId: string, level: string): Promise<void> {
    const response = await this.request("PUT", `/wiki/api/v2/pages/${encodeURIComponent(pageId)}/classification-level`, { id: level, status: "current" });
    if (!response.ok) return rejectResponse(response);
  }

  /** Confluence answers with the address of the file, which already grants access. The token is not sent there. */
  async download(pageId: string, attachmentId: string): Promise<Uint8Array<ArrayBuffer>> {
    const path = `/wiki/rest/api/content/${encodeURIComponent(pageId)}/child/attachment/${encodeURIComponent(attachmentId)}/download`;
    const { status, headers } = await this.request("GET", path, undefined, "manual");
    const location = headers.get("location") ?? "";
    if (status !== 302 || !URL.canParse(location) || !this.isFileHost(new URL(location))) {
      throw new ConfluenceError(status, "Confluence did not say where the file is.");
    }
    try {
      return await readFile(await fetch(location, { redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) }));
    } catch (error: unknown) {
      if (error instanceof ConfluenceError) throw error;
      throw new ConfluenceError(502, "The file could not be downloaded.");
    }
  }

  private toPage(data: Json): Page {
    const id = text(data, "id");
    const version = versionOf(data);
    const webui = asRecord(data["_links"])["webui"];
    const path = typeof webui === "string" && webui.startsWith("/") ? webui : `/pages/viewpage.action?pageId=${id}`;
    return {
      id,
      version,
      title: text(data, "title"),
      spaceId: text(data, "spaceId"),
      authorId: text(data, "authorId"),
      ownerId: typeof data["ownerId"] === "string" ? data["ownerId"] : null,
      parentId: typeof data["parentId"] === "string" ? data["parentId"] : null,
      url: `https://${this.credentials.site}/wiki${path}`,
    };
  }

  /** With `isComplete`, a list that is cut short is an error. */
  private async list(path: string, isComplete = false, onBatch?: (count: number) => void): Promise<Json[]> {
    const items: Json[] = [];
    let next: string | null = path;
    for (let count = 0; next !== null && count < MAX_LIST_PAGES; count += 1) {
      const data: Json = await this.call("GET", next);
      if (Array.isArray(data["results"])) items.push(...data["results"].map(asRecord));
      else if (isComplete) throw new ConfluenceError(502, "Confluence sent an answer without a list.");
      const link = asRecord(data["_links"])["next"];
      next = typeof link === "string" && link.startsWith("/wiki/") ? link : null;
      if (isComplete && next === null && link) throw new ConfluenceError(502, "Confluence did not say where the rest of a list is.");
      if (items.length) onBatch?.(items.length);
    }
    if (isComplete && next !== null) throw new ConfluenceError(502, `Confluence has more than ${PAGE_SIZE * MAX_LIST_PAGES} pages, files or comments in one list, which is more than Galley can copy.`);
    return items;
  }

  private async call(method: string, path: string, body?: Json | readonly Label[] | FormData): Promise<Json> {
    const response = await this.request(method, path, body);
    if (!response.ok) return rejectResponse(response);
    return readJson(response);
  }

  private request(method: string, path: string, body?: Json | readonly Label[] | FormData, redirect: "error" | "manual" = "error"): Promise<Response> {
    const send = (): Promise<Response> => this.send(method, path, body, redirect);
    return this.pace && method === "GET" ? this.pace.run(send) : send();
  }

  private async send(method: string, path: string, body: Json | readonly Label[] | FormData | undefined, redirect: "error" | "manual"): Promise<Response> {
    const { email, token } = this.credentials;
    const isForm = body instanceof FormData;
    try {
      return await fetch(this.base + path, {
        method,
        // A redirect would carry the token to an address we did not choose.
        redirect,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          accept: "application/json",
          authorization: `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}`,
          ...(isForm ? { "x-atlassian-token": "nocheck" } : body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: isForm ? body : JSON.stringify(body) } : {}),
      });
    } catch (error: unknown) {
      const reason = error instanceof Error && error.name === "TimeoutError" ? "took too long to answer" : "could not be reached";
      throw new ConfluenceError(502, `${this.credentials.site} ${reason}. Check your connection and the site name.`);
    }
  }
}
