import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { AdfDoc } from "../src/confluence/adf.js";

export interface FakePage {
  id: string;
  title: string;
  spaceId: string;
  /** The connected person when left out. */
  authorId?: string;
  /** The author when left out. */
  ownerId?: string;
  parentId?: string;
  version: number;
  /** When its last version was made. */
  changedAt?: string;
  body: AdfDoc;
  /** Among the others under the same parent. */
  position?: number;
  /** "current" when left out. */
  status?: "archived" | "trashed";
  /** Who wrote each version. Only the author when left out. */
  editors?: string[];
  /** Others that Confluence lists as contributors. */
  collaborators?: string[];
  /** True when only some people may edit it. */
  isRestricted?: boolean;
  /** True when only some people may see it, and everything under it. */
  isHidden?: boolean;
}
export interface FakeFolder {
  title: string;
  parentId: string;
  spaceId?: string;
  /** "folder" when left out. */
  type?: string;
  position?: number;
  isHidden?: boolean;
}

export interface FakeComment {
  id: string;
  /** The page, or the comment that this one answers. */
  on: string;
  kind: "footer" | "inline";
  version?: number;
}

/** Follows the request and response fields in Atlassian's OpenAPI files for the calls Galley makes. */
export async function startFakeConfluence() {
  const pages = new Map<string, FakePage>();
  const folders = new Map<string, FakeFolder>();
  /** Pages Confluence keeps in its trash. */
  const trash = new Map<string, FakePage>();
  /**
   * Who the token belongs to, whether a file has another id on every page and titles are unique, as in Confluence, and how many items a list holds before it goes on in the next one. */
  const settings = { accountId: "me-1", personalSpace: "7", listSize: 250, ownFiles: false, uniqueTitles: false, retryAfter: "" };
  const names = new Map([["me-1", "Sam Reyes"]]);
  /** Which of them are apps. */
  const apps = new Set<string>();
  const bytesOf = (id: string, title: string): string => contents.get(`${id}/${title}`) ?? contents.get(title) ?? "picture bytes";
  const filesOf = (id: string) =>
    (attachments.get(id) ?? []).map((title) => {
      const own = settings.ownFiles ? `${id}-${title}` : title;
      const { version = 1, size = Buffer.byteLength(bytesOf(id, title)) } = uploads.get(`${id}/${title}`) ?? {};
      return { id: `att-${own}`, title, fileId: `file-${own}`, fileSize: size, version: { number: version } };
    });
  /** Confluence shows nothing for a file of another page, and refuses a second page with the same title. */
  const refusal = (id: string, input: { title: string; body: { value: string } }, spaceId: string): string | null => {
    const files = settings.ownFiles ? [...input.body.value.matchAll(/"id":"(file-[^"]+)"/g)].map(([, file]) => file) : [];
    if (files.some((file) => !filesOf(id).some(({ fileId }) => fileId === file))) return "A file on this page belongs to another page";
    const isTaken = settings.uniqueTitles && [...pages.values()].some((other) => other.id !== id && !other.status && other.spaceId === spaceId && other.title === input.title);
    return isTaken ? "A page with this title already exists" : null;
  };
  /** Status to answer with, by path. 0 drops the connection. With "?cursor" after the path, only for the rest of a long list. */
  const failures = new Map<string, number>();
  const attachments = new Map<string, string[]>();
  /** Version and size of files, by page id and name, such as "201/chart.png". The first version when left out. */
  const uploads = new Map<string, { version: number; size?: number }>();
  /** Content properties of pages, by page id. */
  const properties = new Map<string, { id: string; key: string; value: unknown; version: { number: number } }[]>();
  const labels = new Map<string, { prefix: string; name: string }[]>();
  const comments: FakeComment[] = [];
  /** Data classification levels, by page id, or by "space-" and the id of a space for its default. */
  const levels = new Map<string, string>();
  /** What is in an attachment, by its name or by page id and name. "picture bytes" when left out. */
  const contents = new Map<string, string>();
  /** The home page of each space, by space id. */
  const homes = new Map<string, string>();
  /** Each runs once, before the first request it matches is answered: somebody working in Confluence at the same time. */
  const hooks: { method: string; path: RegExp; change: () => void }[] = [];
  const typeOf = (id: string): string | null => (folders.has(id) ? (folders.get(id)?.type ?? "folder") : id ? "page" : null);
  const requests: { method: string; path: string; authorization: string }[] = [];
  const reply = (page: FakePage) => ({
    id: page.id,
    status: page.status ?? "current",
    title: page.title,
    spaceId: page.spaceId,
    authorId: page.authorId ?? "me-1",
    ownerId: page.ownerId ?? page.authorId ?? "me-1",
    parentId: page.parentId || null,
    parentType: typeOf(page.parentId ?? ""),
    position: page.position ?? null,
    version: { number: page.version, ...(page.changedAt ? { createdAt: page.changedAt } : {}) },
    _links: { webui: `/spaces/ENG/pages/${page.id}` },
  });
  const childrenOf = (id: string) => [
    ...[...pages.values()].filter((page) => page.parentId === id).map((page) => ({ id: page.id, title: page.title, type: "page", status: page.status ?? "current", childPosition: page.position ?? null })),
    ...[...folders].filter(([, folder]) => folder.parentId === id).map(([key, folder]) => ({ id: key, title: folder.title, type: folder.type ?? "folder", status: "current", childPosition: folder.position ?? null })),
  ];
  /** From the top down. */
  const ancestorsOf = (id: string): { id: string; type: string | null }[] => {
    const parentId = (pages.get(id) ?? folders.get(id))?.parentId;
    return parentId ? [...ancestorsOf(parentId), { id: parentId, type: typeOf(parentId) }] : [];
  };
  const descendantsOf = (id: string, depth: number): object[] =>
    depth === 0 ? [] : childrenOf(id).flatMap((child) => [{ ...child, parentId: id }, ...descendantsOf(child.id, depth - 1)]);
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    const raw = bytes.toString("utf8");
    const path = (request.url ?? "").split("?")[0] ?? "";
    requests.push({ method: request.method ?? "", path, authorization: request.headers.authorization ?? "" });
    const hook = hooks.findIndex(({ method, path: pattern }) => method === request.method && pattern.test(path));
    if (hook !== -1) hooks.splice(hook, 1)[0]?.change();
    const send = (status: number, body: unknown): void => {
      response.writeHead(status, { "content-type": "application/json", ...(status === 429 && settings.retryAfter ? { "retry-after": settings.retryAfter } : {}) });
      response.end(JSON.stringify(body));
    };
    const query = new URL(request.url ?? "", "http://localhost").searchParams;
    const start = Number(query.get("cursor") ?? 0);
    const failure = failures.get(start ? `${path}?cursor` : path);
    const sendList = (items: object[]): void => {
      const end = start + settings.listSize;
      const next = new URLSearchParams([...query].filter(([name]) => name !== "cursor"));
      next.set("cursor", String(end));
      send(200, { results: items.slice(start, end), _links: end < items.length ? { next: `${path}?${next}` } : {} });
    };
    if (failure === 0) return void request.socket.destroy();
    if (failure !== undefined) return send(failure, {});
    const id = /\/(?:pages|content)\/(\d+)/.exec(path)?.[1] ?? "";
    const page = pages.get(id);
    if (path === "/wiki/rest/api/user/current") return send(200, { type: "known", accountId: settings.accountId, displayName: "Sam Reyes", personalSpace: { key: settings.personalSpace } });
    if (path === "/wiki/rest/api/user") {
      const accountId = query.get("accountId") ?? "";
      return names.has(accountId) ? send(200, { type: "known", accountId, accountType: apps.has(accountId) ? "app" : "atlassian", displayName: names.get(accountId) }) : send(404, {});
    }
    if (request.method === "POST" && path === "/wiki/api/v2/pages") {
      const input = JSON.parse(raw) as { title: string; spaceId: string; parentId?: string; body: { value: string } };
      let number = 100 + pages.size;
      while (pages.has(String(number)) || trash.has(String(number))) number += 1;
      const problem = refusal(String(number), input, input.spaceId);
      if (problem) return send(400, { errors: [{ title: problem }] });
      // Without a parent, a page goes under the home page, unless it is asked for at the top.
      const home = query.get("root-level") === "true" ? undefined : homes.get(input.spaceId);
      const created = { ...input, ...(input.parentId || !home ? {} : { parentId: home }), id: String(number), authorId: settings.accountId, version: 1, body: JSON.parse(input.body.value) as AdfDoc };
      pages.set(created.id, created);
      return send(200, reply(created));
    }
    const space = (key: string) => ({ id: key, key, name: key, homepageId: homes.get(key) ?? null });
    if (path === "/wiki/api/v2/spaces") return send(200, { results: [space(query.get("keys") ?? "7")], _links: {} });
    const withDefault = /^\/wiki\/api\/v2\/spaces\/([^/]+)\/classification-level\/default$/.exec(path)?.[1];
    if (withDefault) {
      const level = levels.get(`space-${withDefault}`);
      return level ? send(200, { id: level, name: `Level ${level}` }) : send(404, {});
    }
    const spaceOnly = /^\/wiki\/api\/v2\/spaces\/([^/]+)$/.exec(path)?.[1];
    if (spaceOnly) return send(200, space(spaceOnly));
    const spaceId = /^\/wiki\/api\/v2\/spaces\/([^/]+)\/pages$/.exec(path)?.[1];
    if (spaceId) {
      const title = new URL(request.url ?? "", "http://localhost").searchParams.get("title");
      const wanted = query.getAll("status");
      const matches = [...pages.values()].filter((item) => (!wanted.length || wanted.includes(item.status ?? "current")) && item.spaceId === spaceId && (title === null || item.title === title) && (query.get("depth") !== "root" || !item.parentId));
      return sendList(matches.map(reply));
    }
    const [, under] = /^\/wiki\/api\/v2\/[a-z]+s\/(\d+)\/ancestors$/.exec(path) ?? [];
    // Confluence has no next page here: the rest is asked for with the highest one.
    if (under) return send(200, { results: ancestorsOf(under).slice(-Number(query.get("limit") ?? 25)) });
    const [, limitedKind = "", limitedId = ""] = /^\/wiki\/api\/v2\/(folder|whiteboard|database)s\/(\d+)\/restriction-state$/.exec(path) ?? [];
    if (limitedKind) return typeOf(limitedId) === limitedKind ? send(200, { state: folders.get(limitedId)?.isHidden ? "VIEW_RESTRICTED" : "OPEN" }) : send(404, {});
    const above = /^\/wiki\/api\/v2\/pages\/(\d+)\/descendants$/.exec(path)?.[1];
    if (above) return pages.has(above) ? sendList(descendantsOf(above, Number(query.get("depth") ?? 2))) : send(404, {});
    const [, kind = "", containerId = ""] = /^\/wiki\/api\/v2\/(folder|whiteboard|database|embed)s\/(\d+)$/.exec(path) ?? [];
    if (kind) {
      const folder = folders.get(containerId);
      if (!folder || (folder.type ?? "folder") !== kind) return send(404, {});
      return send(200, { id: containerId, type: kind, status: "current", spaceId: folder.spaceId ?? "7", title: folder.title, parentId: folder.parentId || null, parentType: typeOf(folder.parentId), position: folder.position ?? null });
    }
    const trashed = request.method === "GET" && query.getAll("status").includes("trashed") ? trash.get(id) : undefined;
    if (trashed) return send(200, reply({ ...trashed, status: "trashed" }));
    if (path.endsWith("/direct-children")) return send(200, { results: childrenOf(path.split("/").at(-2) ?? ""), _links: {} });
    if (path === "/media/file") return void response.writeHead(200).end(bytesOf(query.get("on") ?? "", query.get("of") ?? ""));
    const file = /\/attachment\/att-([^/]+)\/download$/.exec(path)?.[1];
    if (file) return void response.writeHead(302, { location: `http://localhost:${request.socket.localPort}/media/file?on=${id}&of=${settings.ownFiles && file.startsWith(`${id}-`) ? file.slice(id.length + 1) : file}` }).end();
    const [, commentKind, answered] = /^\/wiki\/api\/v2\/(footer|inline)-comments\/([^/]+)\/children$/.exec(path) ?? [];
    const commentsOn = (on: string, kind: string) => comments.filter((item) => item.on === on && item.kind === kind).map((item) => ({ id: item.id, status: "current", version: { number: item.version ?? 1 } }));
    if (commentKind && answered) return sendList(commentsOn(answered, commentKind));
    if (!page) return send(404, { errors: [{ title: "Not found" }] });
    if (path.endsWith("/child/attachment")) {
      if (request.headers["x-atlassian-token"] !== "nocheck") return send(403, {});
      const name = /filename="([^"]+)"/.exec(raw)?.[1] ?? "";
      const had = attachments.get(id) ?? [];
      const from = bytes.indexOf("\r\n\r\n", bytes.indexOf('name="file"')) + 4;
      const size = bytes.indexOf("\r\n--", from) - from;
      uploads.set(`${id}/${name}`, { version: had.includes(name) ? (uploads.get(`${id}/${name}`)?.version ?? 1) + 1 : 1, size });
      attachments.set(id, [...new Set([...had, name])]);
      return send(200, { results: [] });
    }
    const onPage = /^\/wiki\/api\/v2\/pages\/\d+\/(footer|inline)-comments$/.exec(path)?.[1];
    if (onPage) return sendList(commentsOn(id, onPage));
    const ownProperties = properties.get(id) ?? [];
    const propertyId = /\/properties\/([^/]+)$/.exec(path)?.[1];
    if (path.endsWith("/properties") && request.method === "GET") return sendList(ownProperties);
    if (path.endsWith("/properties")) {
      const { key, value } = JSON.parse(raw) as { key: string; value: unknown };
      if (ownProperties.some((item) => item.key === key)) return send(400, { errors: [{ title: "Property exists" }] });
      const created = { id: `${id}${ownProperties.length + 1}`, key, value, version: { number: 1 } };
      properties.set(id, [...ownProperties, created]);
      return send(200, created);
    }
    if (propertyId) {
      const { key, value, version } = JSON.parse(raw) as { key: string; value: unknown; version: { number: number } };
      if (ownProperties.find((item) => item.id === propertyId)?.version.number !== version.number - 1) return send(409, {});
      properties.set(id, ownProperties.map((item) => (item.id === propertyId ? { id: propertyId, key, value, version } : item)));
      return send(200, { id: propertyId, key, value, version });
    }
    if (path.endsWith("/labels")) return sendList((labels.get(id) ?? []).map((label) => ({ id: label.name, ...label })));
    if (request.method === "POST" && path.endsWith("/label")) {
      const added = JSON.parse(raw) as { prefix: string; name: string }[];
      labels.set(id, [...(labels.get(id) ?? []).filter(({ name }) => !added.some((item) => item.name === name)), ...added]);
      return send(200, { results: labels.get(id) });
    }
    if (path.endsWith("/classification-level")) {
      if (request.method === "PUT") levels.set(id, (JSON.parse(raw) as { id: string }).id);
      if (request.method === "PUT") return void response.writeHead(204).end();
      return levels.has(id) ? send(200, { id: levels.get(id), name: `Level ${levels.get(id)}` }) : send(404, {});
    }
    if (path.endsWith("/versions")) {
      const editors = page.editors ?? [page.authorId ?? "me-1"];
      return sendList(editors.map((authorId, index) => ({ number: editors.length - index, authorId })));
    }
    if (path.endsWith("/restriction-state")) return send(200, { state: page.isHidden ? "VIEW_RESTRICTED" : page.isRestricted ? "EDIT_RESTRICTED" : "OPEN" });
    const beside = /\/move\/after\/(\d+)$/.exec(path)?.[1];
    if (request.method === "PUT" && beside) {
      const { parentId, position } = pages.get(beside)!;
      pages.set(id, { ...page, ...(parentId === undefined ? {} : { parentId }), ...(position === undefined ? {} : { position: position + 0.5 }) });
      return send(200, { pageId: id });
    }
    const target = /\/move\/append\/(\d+)$/.exec(path)?.[1];
    if (request.method === "PUT" && target) {
      pages.set(id, { ...page, parentId: target });
      return send(200, { pageId: id });
    }
    if (request.method === "DELETE") {
      // Confluence moves the pages under a deleted one up.
      for (const child of pages.values()) if (child.parentId === id) child.parentId = page.parentId ?? "";
      trash.set(id, page);
      pages.delete(id);
      return void response.writeHead(204).end();
    }
    if (path.endsWith("/attachments")) {
      return sendList(filesOf(id));
    }
    if (request.method === "PUT") {
      const input = JSON.parse(raw) as { title: string; version: { number: number }; body: { value: string } };
      if (input.version.number !== page.version + 1) return send(409, {});
      const problem = refusal(id, input, page.spaceId);
      if (problem) return send(400, { errors: [{ title: problem }] });
      pages.set(id, { ...page, editors: [...(page.editors ?? [page.authorId ?? "me-1"]), settings.accountId], title: input.title, version: input.version.number, body: JSON.parse(input.body.value) as AdfDoc });
    }
    const current = pages.get(id) ?? page;
    const wantsBody = request.url?.includes("body-format=atlas_doc_format");
    const collaborators = [...new Set([...(current.collaborators ?? []), ...(current.editors ?? [current.authorId ?? "me-1"])])].map((accountId) => ({ accountId }));
    return send(200, { ...reply(current), ...(query.get("include-collaborators") === "true" ? { collaborators } : {}), ...(wantsBody ? { body: { atlas_doc_format: { value: JSON.stringify(current.body) } } } : {}) });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    pages,
    folders,
    trash,
    settings,
    names,
    apps,
    homes,
    failures,
    hooks,
    attachments,
    uploads,
    contents,
    properties,
    labels,
    comments,
    levels,
    requests,
    close: () => new Promise<void>((resolve) => void server.close(() => resolve())),
  };
}
