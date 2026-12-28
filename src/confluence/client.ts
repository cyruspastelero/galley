/** The few Confluence Cloud REST calls Galley makes, as the person whose API token it is. */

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
  version: number;
  url: string;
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
}

const PAGE_SIZE = 250;
const MAX_LIST_PAGES = 20;
const TIMEOUT_MS = 30_000;

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};
}
function text(source: Json, field: string): string {
  const value = source[field];
  if (typeof value !== "string") throw new ConfluenceError(502, `Confluence sent an answer without "${field}".`);
  return value;
}

/** Accepts "acme", "acme.atlassian.net" or a page address. Only Atlassian's own hosts, so the token goes nowhere else. */
export function parseSite(input: string): string | null {
  const trimmed = input.trim();
  const address = /^[a-z0-9-]+$/i.test(trimmed) ? `https://${trimmed}.atlassian.net` : /^https:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  if (!URL.canParse(address)) return null;
  const { hostname } = new URL(address);
  return /^[a-z0-9-]+\.atlassian\.net$/.test(hostname) ? hostname : null;
}

function explain(status: number, detail: string): string {
  if (status === 401) return "Confluence did not accept the email and API token. Connect again with a current token.";
  if (status === 403) return "Your Confluence account is not allowed to do that here.";
  if (status === 404) return "Confluence could not find that, or your account cannot see it.";
  if (status === 409) return "The page changed in Confluence at the same moment. Try again.";
  if (status === 413) return "The document is too large for Confluence. The limit is 5 MB.";
  if (status === 429) return "Confluence is limiting requests. Wait a minute and try again.";
  return `Confluence answered ${status}${detail ? `: ${detail}` : "."}`;
}

async function readDetail(response: Response): Promise<string> {
  const body = await response.text();
  try {
    const data = asRecord(JSON.parse(body));
    const first = Array.isArray(data["errors"]) ? asRecord(data["errors"][0]) : {};
    const detail = first["detail"] ?? first["title"] ?? data["message"];
    return typeof detail === "string" ? detail.slice(0, 300) : "";
  } catch {
    return ""; // An HTML error page says nothing the status does not.
  }
}

export class ConfluenceClient {
  /** `base` is replaced in tests. */
  constructor(
    private readonly credentials: Credentials,
    private readonly base = `https://${credentials.site}`,
    private readonly gateway = "https://api.atlassian.com",
  ) {}

  /** Tokens limited to scopes are refused on the site itself and only work through Atlassian's gateway. */
  static async connect(credentials: Credentials): Promise<{ client: ConfluenceClient; person: Person }> {
    const direct = new ConfluenceClient(credentials);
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
    const cloudId = response.ok ? asRecord(await response.json())["cloudId"] : undefined;
    if (typeof cloudId !== "string") throw new ConfluenceError(401, explain(401, ""));
    return new ConfluenceClient(this.credentials, `${this.gateway}/ex/confluence/${encodeURIComponent(cloudId)}`);
  }

  async me(): Promise<Person> {
    const data = await this.call("GET", "/wiki/rest/api/user/current");
    if (data["type"] === "anonymous") throw new ConfluenceError(401, explain(401, ""));
    return { accountId: text(data, "accountId"), displayName: text(data, "displayName") };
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

  async createPage(spaceId: string, parentId: string | null, { title, body }: PageInput): Promise<Page> {
    const data = await this.call("POST", "/wiki/api/v2/pages", {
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
  async upload(pageId: string, name: string, type: string, content: Uint8Array<ArrayBuffer>): Promise<void> {
    const form = new FormData();
    form.append("file", new Blob([content], { type }), name);
    form.append("minorEdit", "true");
    await this.call("PUT", `/wiki/rest/api/content/${encodeURIComponent(pageId)}/child/attachment`, form);
  }

  /** File ids by file name. Page bodies refer to a picture by this id, not by its attachment id. */
  async fileIds(pageId: string): Promise<Map<string, string>> {
    const items = await this.list(`/wiki/api/v2/pages/${encodeURIComponent(pageId)}/attachments?status=current&limit=${PAGE_SIZE}`);
    return new Map(items.map((item) => [text(item, "title"), text(item, "fileId")]));
  }

  private toPage(data: Json): Page {
    const id = text(data, "id");
    const version = asRecord(data["version"])["number"];
    if (typeof version !== "number") throw new ConfluenceError(502, 'Confluence sent a page without a "version".');
    const webui = asRecord(data["_links"])["webui"];
    const path = typeof webui === "string" && webui.startsWith("/") ? webui : `/pages/viewpage.action?pageId=${id}`;
    return {
      id,
      version,
      title: text(data, "title"),
      spaceId: text(data, "spaceId"),
      authorId: text(data, "authorId"),
      url: `https://${this.credentials.site}/wiki${path}`,
    };
  }

  private async list(path: string): Promise<Json[]> {
    const items: Json[] = [];
    let next: string | null = path;
    for (let count = 0; next !== null && count < MAX_LIST_PAGES; count += 1) {
      const data: Json = await this.call("GET", next);
      if (Array.isArray(data["results"])) items.push(...data["results"].map(asRecord));
      const link = asRecord(data["_links"])["next"];
      next = typeof link === "string" && link.startsWith("/wiki/") ? link : null;
    }
    return items;
  }

  private async call(method: string, path: string, body?: Json | FormData): Promise<Json> {
    const { email, token } = this.credentials;
    const isForm = body instanceof FormData;
    let response: Response;
    try {
      response = await fetch(this.base + path, {
        method,
        // A redirect would carry the token to an address we did not choose.
        redirect: "error",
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
    if (!response.ok) throw new ConfluenceError(response.status, explain(response.status, await readDetail(response)));
    return asRecord(await response.json());
  }
}
