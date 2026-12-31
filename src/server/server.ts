import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCopy, buildDoc } from "../core/document.js";
import type { SyncProgress } from "../core/progress.js";
import { templates, titleFromPath } from "../core/templates.js";
import type { CopyTarget, Doc } from "../core/types.js";
import { Access } from "./access.js";
import { ArrangedDocs } from "./arrange.js";
import { configFolder } from "../confluence/config-folder.js";
import { Mirror } from "../confluence/mirror.js";
import { ConfluenceRoutes } from "./confluence-routes.js";
import { DocEvents } from "./events.js";
import { saveFolder, sendZip } from "./export-routes.js";
import { sendAppFile, sendDocFile } from "./files.js";
import { assertLocalRequest, HttpError, MAX_PUBLISH_BYTES, readJson, requireString, SECURITY_HEADERS, sendError, sendJson } from "./http.js";
import { MirrorRoutes } from "./mirror-routes.js";
import { createFromTemplate } from "./new-doc.js";
import { DocStore, StoreError } from "./store.js";
import { warn } from "./warnings.js";

export const VERSION = "0.11.0";
/** A stable label for links, never a credential. The root is the canonical path from DocStore. */
export const workspaceId = (root: string) => createHash("sha256").update(root).digest("hex").slice(0, 24);
const APP_ROOT = fileURLToPath(new URL("../web", import.meta.url));
const TARGETS: readonly string[] = ["confluence", "google", "markdown"] satisfies CopyTarget[];

interface Context {
  store: DocStore;
  arranged: ArrangedDocs;
  events: DocEvents;
  confluence: ConfluenceRoutes;
  mirror: MirrorRoutes;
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
    sendJson(response, 200, { name: basename(store.root), root: store.root, workspace: workspaceId(store.root), version: VERSION, templates }),
  "GET /api/tree": async ({ store, arranged, response }) => sendJson(response, 200, { docs: await store.list(), arranged: await arranged.read() }),
  "GET /api/doc": async ({ store, confluence, response, url }) => sendJson(response, 200, await confluence.withDrawings(await store.read(requireQuery(url, "path")))),
  "GET /api/search": async ({ store, response, url }) =>
    sendJson(response, 200, { results: await store.search(requireQuery(url, "q")) }),
  // handle() verified the workspace if supplied. Older tabs do not identify their folder.
  "GET /api/events": ({ events, response, url }) => events.subscribe(response, url.searchParams.getAll("workspace").length === 1),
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
    const made = await createFromTemplate(store, path, title, body["template"] === undefined ? "blank" : requireString(body, "template"));
    if (!made) throw new HttpError(400, "There is no template with that name.");
    sendJson(response, 201, made.doc);
  },
  "PUT /api/doc": async ({ store, confluence, request, response }) => {
    const body = await readJson(request);
    sendJson(response, 200, await confluence.withDrawings(await store.save(requireString(body, "path"), requireString(body, "markdown"), requireString(body, "baseHash"), "edited")));
  },
  "POST /api/rename": async ({ confluence, request, response }) => {
    const body = await readJson(request);
    const [from, to] = [requireString(body, "from"), requireString(body, "to")];
    sendJson(response, 200, await confluence.withDrawings(await confluence.move(from, to)));
  },
  "POST /api/arrange": async ({ confluence, request, response }) => {
    const body = await readJson(request);
    const order = body["order"];
    if (!Array.isArray(order) || !order.every((item) => typeof item === "string")) throw new HttpError(400, '"order" must be a list of paths.');
    sendJson(response, 200, { path: await confluence.arrange(requireString(body, "item"), requireString(body, "into"), order) });
  },
  "POST /api/trash": async ({ confluence, request, response }) =>
    sendJson(response, 200, { trashedTo: await confluence.trash(requireString(await readJson(request), "path")) }),
  "GET /api/export": ({ store, response, url }) => sendZip(store, requireQuery(url, "folder"), response),
  "POST /api/export": async ({ store, request, response }) => saveFolder(store, requireString(await readJson(request), "folder"), response),
  "GET /api/history": async ({ store, response, url }) => {
    const path = requireQuery(url, "path");
    await store.noteDisk(path);
    sendJson(response, 200, { versions: await store.versions(path) });
  },
  "GET /api/history/version": async ({ store, confluence, response, url }) => {
    const path = requireQuery(url, "path");
    const { version, markdown, before } = await store.version(path, requireQuery(url, "id"));
    const shown = (text: string): Promise<Doc> => confluence.withDrawings(buildDoc(path, text, version.time));
    sendJson(response, 200, { version, doc: await shown(markdown), before: before === null ? null : (await shown(before)).blocks });
  },
  "POST /api/history/restore": async ({ store, confluence, request, response }) => {
    const body = await readJson(request);
    const { doc } = await store.restore(requireString(body, "path"), requireString(body, "id"), requireString(body, "baseHash"));
    sendJson(response, 200, await confluence.withDrawings(doc));
  },
  "GET /api/mirror": ({ mirror, response }) => mirror.read(response),
  "POST /api/mirror/start": async ({ mirror, request, response }) => mirror.start(await readJson(request), response),
  "POST /api/mirror/sync": ({ mirror, response }) => mirror.sync(response),
  "POST /api/mirror/bulk/plan": async ({ confluence, request, response }) => confluence.bulk(await readJson(request), response, false),
  "POST /api/mirror/bulk": async ({ confluence, request, response }) => confluence.bulk(await readJson(request, MAX_PUBLISH_BYTES), response, true),
  "POST /api/mirror/synced": async ({ mirror, request, response }) => mirror.setSynced(await readJson(request), response),
  "POST /api/mirror/add": async ({ mirror, request, response }) => mirror.add(await readJson(request), response),
  "POST /api/mirror/copy": async ({ mirror, request, response }) => mirror.copy(await readJson(request), response),
  "POST /api/mirror/resolve": async ({ mirror, request, response }) => mirror.resolve(await readJson(request), response),
  "POST /api/mirror/put-back": async ({ mirror, request, response }) => mirror.putBack(await readJson(request), response),
  "GET /api/icons": async ({ store, response, url }) => sendJson(response, 200, { icons: await store.iconFiles(url.searchParams.get("doc") ?? "") }),
  "GET /api/confluence": ({ confluence, response, url }) => confluence.status(url.searchParams.get("path"), url.searchParams.get("site"), response),
  "GET /api/confluence/sites": ({ confluence, response, url }) => confluence.sites(url.searchParams.get("path"), response),
  "POST /api/confluence/connect": async ({ confluence, request, response }) => confluence.connect(await readJson(request), response),
  "POST /api/confluence/disconnect": async ({ confluence, request, response }) => confluence.disconnect(await readJson(request), response),
  "GET /api/confluence/spaces": ({ confluence, response, url }) => confluence.spaces(url.searchParams.get("site"), response),
  "GET /api/confluence/pages": ({ confluence, response, url }) => confluence.pages(requireQuery(url, "space"), url.searchParams.get("site"), response),
  "GET /api/confluence/page": ({ confluence, response, url }) => confluence.page(requireQuery(url, "path"), response),
  "GET /api/confluence/originals": ({ confluence, response, url }) => confluence.originals(url.searchParams, response),
  "GET /api/confluence/compare": ({ confluence, response, url }) =>
    confluence.compare(requireQuery(url, "path"), requireQuery(url, "mode"), url.searchParams.get("sourceKey"), response),
  "POST /api/confluence/original": async ({ confluence, request, response }) =>
    confluence.sendOriginal("update", await readJson(request, MAX_PUBLISH_BYTES), response),
  "POST /api/confluence/original/link": async ({ confluence, request, response }) =>
    confluence.linkOriginal(await readJson(request), response),
  "GET /api/confluence/original/replace": ({ confluence, response, url }) =>
    confluence.originalPlan(requireQuery(url, "path"), requireQuery(url, "sourceKey"), false, url.searchParams.get("changeAuthor") === "true", response),
  "POST /api/confluence/original/replace": async ({ confluence, request, response }) =>
    confluence.sendOriginal("replace", await readJson(request, MAX_PUBLISH_BYTES), response),
  "GET /api/confluence/original/replace/cancel": ({ confluence, response, url }) =>
    confluence.originalPlan(requireQuery(url, "path"), requireQuery(url, "sourceKey"), true, false, response),
  "POST /api/confluence/original/replace/cancel": async ({ confluence, request, response }) =>
    confluence.sendOriginal("cancel", await readJson(request), response),
  "POST /api/confluence/import": async ({ confluence, request, response }) => confluence.import(await readJson(request), response),
  "GET /api/confluence/imported-folders": ({ confluence, response }) => confluence.importedFolders(response),
  "POST /api/confluence/imported-folders/sync": async ({ confluence, request, response, url }) => {
    if ([...url.searchParams.keys()].some((field) => field !== "workspace")) {
      throw new HttpError(400, "Choose an imported folder in My docs.");
    }
    return confluence.syncImportedFolder(await readJson(request), response);
  },
  "GET /api/confluence/replace": ({ confluence, response, url }) => confluence.replacePlan(requireQuery(url, "path"), response, url.searchParams.get("changeAuthor") === "true"),
  "GET /api/confluence/replace/cancel": ({ confluence, response, url }) => confluence.cancelPlan(requireQuery(url, "path"), response),
  "POST /api/confluence/replace/cancel": async ({ confluence, request, response }) => confluence.cancelReplace(await readJson(request), response),
  "POST /api/confluence/replace": async ({ confluence, request, response }) => confluence.replace(await readJson(request, MAX_PUBLISH_BYTES), response),
  "GET /api/confluence/push": ({ confluence, response, url }) => confluence.pushPlan(url.searchParams.get("space"), url.searchParams.get("site"), response),
  "POST /api/confluence/push": async ({ confluence, request, response }) => confluence.push(await readJson(request, MAX_PUBLISH_BYTES), response),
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

const SIGNED_OUT = "Galley does not know this browser. Open the private file shown in Galley’s terminal, then try this link again.";

async function handle(shared: Omit<Context, "url">, access: Access, instance?: string): Promise<void> {
  const { request, response, store } = shared;
  assertLocalRequest(request);
  const address = `http://localhost${request.url ?? "/"}`;
  if (!request.url?.startsWith("/") || request.url.startsWith("//") || !URL.canParse(address)) {
    throw new HttpError(400, "That address is not valid.");
  }
  const url = new URL(address);
  const workspace = url.searchParams.get("workspace");
  if (workspace !== null && workspace !== workspaceId(store.root)) {
    throw new HttpError(409, "This link belongs to a different folder. Open its folder in Galley and make a new link.", "wrong-root");
  }
  // The CLI can check that the same process still owns this port without sending or receiving a key.
  if (instance && request.method === "HEAD" && url.pathname === "/") {
    response.writeHead(204, { ...SECURITY_HEADERS, "cache-control": "no-store", "x-galley-instance": instance });
    response.end();
    return;
  }
  // The app's own files are public. Everything that touches the docs or Confluence is not.
  if (/^\/(api|files)\//.test(url.pathname) && !access.allows(request, url)) throw new HttpError(401, SIGNED_OUT);
  // An old tab may pick up a new key on the same port. It still belongs to the folder it opened.
  const root = request.headers["x-galley-root"];
  if (root !== undefined && root !== encodeURIComponent(store.root)) {
    throw new HttpError(409, "This address now opens another folder. Restart Galley with the original folder to save here.", "wrong-root");
  }
  const context: Context = { ...shared, url };
  const route = routes[`${request.method} ${url.pathname}`];
  if (route) return route(context);
  if (request.method !== "GET" || url.pathname.startsWith("/api/")) throw new HttpError(404, "Not found.");
  if (url.pathname.startsWith("/files/")) return sendDocFile(response, store, decodePath(url.pathname.slice("/files/".length)));
  return sendAppFile(response, APP_ROOT, decodePath(url.pathname));
}

export interface RunningServer {
  /** The plain address. It serves the app, but no docs without the key. */
  url: string;
  /** The address with the key. Works until the server stops. */
  link: string;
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

export interface ServerOptions {
  /** Public, random identifier for a CLI process, never used for access. */
  instance?: string;
  /** How often to bring changes from Confluence, starting right away. Left out, that only happens when asked. */
  syncEveryMs?: number;
}

/** Show the newest operation. An older one may still be running when it finishes. */
export function progressChannels(report: (value: SyncProgress | null) => void) {
  const pending = new Map<symbol, SyncProgress>();
  let shown: SyncProgress | null = null;
  return () => {
    const operation = Symbol();
    return (value: SyncProgress | null) => {
      if (value) pending.set(operation, value);
      else pending.delete(operation);
      const latest = [...pending.values()].at(-1) ?? null;
      if (shown === latest) return;
      shown = latest;
      report(latest);
    };
  };
}

export async function startServer(folder: string, port: number, { syncEveryMs, instance }: ServerOptions = {}): Promise<RunningServer> {
  const store = await DocStore.open(folder);
  const noted = (work: Promise<void>): void => {
    work.catch((error: unknown) => {
      if (!(error instanceof StoreError)) warn("change", error);
    });
  };
  const order = join(configFolder(), "arranged", `${workspaceId(store.root)}.json`);
  const arranged = new ArrangedDocs(store, order);
  const settings = [...["mirrors.json", "pages.json"].map((name) => join(configFolder(), name)), order];
  const events = await DocEvents.start(store, settings, (path) => noted(store.noteDisk(path)));
  const { onProblem } = store.history;
  store.history.onProblem = (message) => {
    onProblem(message);
    events.historyFailed(message);
  };
  const channel = progressChannels((progress) => events.report(progress));
  const copy = new Mirror(store, () => events.mirrorChanged(), channel());
  const confluence = new ConfluenceRoutes(store, copy, channel, arranged);
  const mirror = new MirrorRoutes(copy, (site) => confluence.require(site), (error) => confluence.forgetRefused(error));
  const access = new Access();
  const server = createServer((request, response) => {
    handle({ store, arranged, events, confluence, mirror, request, response }, access, instance).catch((error: unknown) => {
      confluence.forgetRefused(error);
      sendError(response, error);
    });
  });
  let isClosing = false;
  try {
    const actualPort = await listen(server, port);
    const looking = store.noteAll(() => isClosing).catch((error: unknown) => warn("scan", error));
    if (syncEveryMs) mirror.schedule(syncEveryMs);
    // Not "localhost": that can also mean ::1, where another account's program may be listening for the key.
    const url = `http://127.0.0.1:${actualPort}`;
    return {
      url,
      // "?open" makes a tab that already shows Galley load again instead of only changing its hash.
      link: `${url}/?open#key=${access.key}`,
      close: async () => {
        isClosing = true;
        await mirror.close();
        await events.close();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await looking;
        await store.settled();
      },
    };
  } catch (error: unknown) {
    await events.close();
    throw error;
  }
}
