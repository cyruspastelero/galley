import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCopy } from "../core/document.js";
import { fillTemplate, templates, titleFromPath, todayIso } from "../core/templates.js";
import type { CopyTarget } from "../core/types.js";
import { ConfluenceRoutes } from "./confluence-routes.js";
import { DocEvents } from "./events.js";
import { sendAppFile, sendDocFile } from "./files.js";
import { assertLocalRequest, HttpError, MAX_PUBLISH_BYTES, readJson, requireString, SECURITY_HEADERS, sendError, sendJson } from "./http.js";
import { Session } from "./session.js";
import { DocStore } from "./store.js";

export const VERSION = "0.1.0";
const APP_ROOT = fileURLToPath(new URL("../web", import.meta.url));
const TARGETS: readonly string[] = ["confluence", "google", "markdown"] satisfies CopyTarget[];

interface Context {
  store: DocStore;
  events: DocEvents;
  confluence: ConfluenceRoutes;
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
}
type Handler = (context: Context) => Promise<void> | void;

function requireQuery(url: URL, name: string): string {
  const value = url.searchParams.get(name);
  if (value === null) throw new HttpError(400, `"${name}" is required.`);
  return value;
}

const routes: Record<string, Handler> = {
  "GET /api/state": ({ store, response }) =>
    sendJson(response, 200, { name: basename(store.root), root: store.root, version: VERSION, templates }),
  "GET /api/tree": async ({ store, response }) => sendJson(response, 200, { docs: await store.list() }),
  "GET /api/doc": async ({ store, response, url }) => sendJson(response, 200, await store.read(requireQuery(url, "path"))),
  "GET /api/search": async ({ store, response, url }) =>
    sendJson(response, 200, { results: await store.search(requireQuery(url, "q")) }),
  "GET /api/events": ({ events, response }) => events.subscribe(response),
  "GET /api/copy": async ({ store, response, url }) => {
    const target = requireQuery(url, "target");
    if (!TARGETS.includes(target)) throw new HttpError(400, `Target must be one of: ${TARGETS.join(", ")}.`);
    const { path, markdown } = await store.read(requireQuery(url, "path"));
    sendJson(response, 200, buildCopy(path, markdown, target as CopyTarget));
  },
  "POST /api/doc": async ({ store, request, response }) => {
    const body = await readJson(request);
    const path = requireString(body, "path");
    const title = typeof body["title"] === "string" && body["title"].trim() ? body["title"] : titleFromPath(path);
    const markdown = fillTemplate(body["template"] === undefined ? "blank" : requireString(body, "template"), title, todayIso());
    if (markdown === null) throw new HttpError(400, "There is no template with that name.");
    sendJson(response, 201, await store.create(path, markdown));
  },
  "PUT /api/doc": async ({ store, request, response }) => {
    const body = await readJson(request);
    sendJson(response, 200, await store.save(requireString(body, "path"), requireString(body, "markdown"), requireString(body, "baseHash")));
  },
  "POST /api/rename": async ({ store, confluence, request, response }) => {
    const body = await readJson(request);
    const [from, to] = [requireString(body, "from"), requireString(body, "to")];
    const doc = await store.rename(from, to);
    await confluence.updateLinks((links) => links.move(from, to));
    sendJson(response, 200, doc);
  },
  "POST /api/trash": async ({ store, confluence, request, response }) => {
    const path = requireString(await readJson(request), "path");
    const trashedTo = await store.trash(path);
    await confluence.updateLinks((links) => links.remove(path));
    sendJson(response, 200, { trashedTo });
  },
  "GET /api/confluence": ({ confluence, response }) => confluence.status(response),
  "POST /api/confluence/connect": async ({ confluence, request, response }) => confluence.connect(await readJson(request), response),
  "POST /api/confluence/disconnect": ({ confluence, response }) => confluence.disconnect(response),
  "GET /api/confluence/spaces": ({ confluence, response }) => confluence.spaces(response),
  "GET /api/confluence/pages": ({ confluence, response, url }) => confluence.pages(requireQuery(url, "space"), response),
  "GET /api/confluence/page": ({ confluence, response, url }) => confluence.page(requireQuery(url, "path"), response),
  "POST /api/confluence/publish": async ({ confluence, request, response }) =>
    confluence.publish(await readJson(request, MAX_PUBLISH_BYTES), response),
};

function decodePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    throw new HttpError(400, "That address is not valid.");
  }
}

const SIGNED_OUT = "Galley does not know this browser. Open the link shown in the terminal where Galley is running.";

function followLink(session: Session, request: IncomingMessage, response: ServerResponse, key: string): void {
  const cookie = session.open(request, key);
  if (cookie === null) throw new HttpError(401, SIGNED_OUT);
  response.writeHead(303, { ...SECURITY_HEADERS, location: "/", "set-cookie": cookie, "cache-control": "no-store" });
  response.end();
}

async function handle(shared: Omit<Context, "url">, session: Session): Promise<void> {
  const { request, response, store } = shared;
  const address = `http://localhost${request.url ?? "/"}`;
  if (!request.url?.startsWith("/") || request.url.startsWith("//") || !URL.canParse(address)) {
    throw new HttpError(400, "That address is not valid.");
  }
  const url = new URL(address);
  assertLocalRequest(request, url.pathname);
  const key = url.searchParams.get("key");
  if (request.method === "GET" && url.pathname === "/" && key !== null) return followLink(session, request, response, key);
  // The app's own files are public. Everything that touches the docs or Confluence is not.
  if (/^\/(api|files)\//.test(url.pathname) && !session.isOpen(request)) throw new HttpError(401, SIGNED_OUT);
  const context: Context = { ...shared, url };
  const route = routes[`${request.method} ${url.pathname}`];
  if (route) return route(context);
  if (request.method !== "GET" || url.pathname.startsWith("/api/")) throw new HttpError(404, "Not found.");
  if (url.pathname.startsWith("/files/")) return sendDocFile(response, store, decodePath(url.pathname.slice("/files/".length)));
  return sendAppFile(response, APP_ROOT, decodePath(url.pathname));
}

export interface RunningServer {
  /** The plain address. A browser needs one of the links below before it can see any docs. */
  url: string;
  /** For the person at the terminal. Works until the server stops. */
  terminalLink: string;
  /** For opening the browser. Each link works once. */
  browserLink(): string;
  close(): Promise<void>;
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      resolve(typeof address === "object" && address !== null ? address.port : port);
    });
  });
}

export async function startServer(folder: string, port: number): Promise<RunningServer> {
  const store = await DocStore.open(folder);
  const events = await DocEvents.start(store.root);
  const confluence = new ConfluenceRoutes(store);
  const session = new Session();
  const server = createServer((request, response) => {
    handle({ store, events, confluence, request, response }, session).catch((error: unknown) => sendError(response, error));
  });
  try {
    const actualPort = await listen(server, port);
    const url = `http://localhost:${actualPort}`;
    return {
      url,
      terminalLink: `${url}/?key=${session.key}`,
      browserLink: () => `${url}/?key=${session.issueTicket()}`,
      close: async () => {
        await events.close();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      },
    };
  } catch (error: unknown) {
    await events.close();
    throw error;
  }
}
