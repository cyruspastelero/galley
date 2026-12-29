import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { AdfDoc } from "../src/confluence/adf.js";

export interface FakePage {
  id: string;
  title: string;
  spaceId: string;
  /** The connected person when left out. */
  authorId?: string;
  parentId?: string;
  version: number;
  /** When its last version was made. */
  changedAt?: string;
  body: AdfDoc;
  /** Among the others under the same parent. */
  position?: number;
  /** "current" when left out. */
  status?: "archived" | "trashed";
}
export interface FakeFolder {
  title: string;
  parentId: string;
  /** "folder" when left out. */
  type?: string;
  position?: number;
}

/** Follows the request and response fields in Atlassian's OpenAPI files for the calls Galley makes. */
export async function startFakeConfluence() {
  const pages = new Map<string, FakePage>();
  const folders = new Map<string, FakeFolder>();
  /** Pages Confluence keeps in its trash. */
  const trash = new Map<string, FakePage>();
  /** Who the token belongs to, and how many items a list holds before it goes on in the next one. */
  const settings = { accountId: "me-1", personalSpace: "7", listSize: 250 };
  /** Status to answer with, by path. 0 drops the connection. With "?cursor" after the path, only for the rest of a long list. */
  const failures = new Map<string, number>();
  const attachments = new Map<string, string[]>();
  /** What is in an attachment, by its name. "picture bytes" when left out. */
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
  const descendantsOf = (id: string, depth: number): object[] =>
    depth === 0 ? [] : childrenOf(id).flatMap((child) => [{ ...child, parentId: id }, ...descendantsOf(child.id, depth - 1)]);
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString("latin1");
    const path = (request.url ?? "").split("?")[0] ?? "";
    requests.push({ method: request.method ?? "", path, authorization: request.headers.authorization ?? "" });
    const hook = hooks.findIndex(({ method, path: pattern }) => method === request.method && pattern.test(path));
    if (hook !== -1) hooks.splice(hook, 1)[0]?.change();
    const send = (status: number, body: unknown): void => {
      response.writeHead(status, { "content-type": "application/json" });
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
    if (request.method === "POST" && path === "/wiki/api/v2/pages") {
      const input = JSON.parse(raw) as { title: string; spaceId: string; parentId?: string; body: { value: string } };
      const created = { ...input, id: String(100 + pages.size), version: 1, body: JSON.parse(input.body.value) as AdfDoc };
      pages.set(created.id, created);
      return send(200, reply(created));
    }
    const space = (key: string) => ({ id: key, key, name: key, homepageId: homes.get(key) ?? null });
    if (path === "/wiki/api/v2/spaces") return send(200, { results: [space(query.get("keys") ?? "7")], _links: {} });
    const spaceOnly = /^\/wiki\/api\/v2\/spaces\/([^/]+)$/.exec(path)?.[1];
    if (spaceOnly) return send(200, space(spaceOnly));
    const spaceId = /^\/wiki\/api\/v2\/spaces\/([^/]+)\/pages$/.exec(path)?.[1];
    if (spaceId) {
      const title = new URL(request.url ?? "", "http://localhost").searchParams.get("title");
      const wanted = query.getAll("status");
      const matches = [...pages.values()].filter((item) => (!wanted.length || wanted.includes(item.status ?? "current")) && item.spaceId === spaceId && (title === null || item.title === title) && (query.get("depth") !== "root" || !item.parentId));
      return sendList(matches.map(reply));
    }
    const above = /^\/wiki\/api\/v2\/pages\/(\d+)\/descendants$/.exec(path)?.[1];
    if (above) return pages.has(above) ? sendList(descendantsOf(above, Number(query.get("depth") ?? 2))) : send(404, {});
    const [, kind = "", containerId = ""] = /^\/wiki\/api\/v2\/(folder|whiteboard|database|embed)s\/(\d+)$/.exec(path) ?? [];
    if (kind) {
      const folder = folders.get(containerId);
      if (!folder || (folder.type ?? "folder") !== kind) return send(404, {});
      return send(200, { id: containerId, type: kind, status: "current", title: folder.title, parentId: folder.parentId || null, parentType: typeOf(folder.parentId), position: folder.position ?? null });
    }
    const trashed = request.method === "GET" && query.getAll("status").includes("trashed") ? trash.get(id) : undefined;
    if (trashed) return send(200, reply({ ...trashed, status: "trashed" }));
    if (path.endsWith("/direct-children")) return send(200, { results: childrenOf(path.split("/").at(-2) ?? ""), _links: {} });
    if (path === "/media/file") return void response.writeHead(200).end(contents.get(query.get("of") ?? "") ?? "picture bytes");
    const file = /\/attachment\/att-([^/]+)\/download$/.exec(path)?.[1];
    if (file) return void response.writeHead(302, { location: `http://localhost:${request.socket.localPort}/media/file?of=${file}` }).end();
    if (!page) return send(404, { errors: [{ title: "Not found" }] });
    if (path.endsWith("/child/attachment")) {
      if (request.headers["x-atlassian-token"] !== "nocheck") return send(403, {});
      attachments.set(id, [...(attachments.get(id) ?? []), /filename="([^"]+)"/.exec(raw)?.[1] ?? ""]);
      return send(200, { results: [] });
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
      return send(200, { results: (attachments.get(id) ?? []).map((title) => ({ id: `att-${title}`, title, fileId: `file-${title}` })), _links: {} });
    }
    if (request.method === "PUT") {
      const input = JSON.parse(raw) as { title: string; version: { number: number }; body: { value: string } };
      if (input.version.number !== page.version + 1) return send(409, {});
      pages.set(id, { ...page, title: input.title, version: input.version.number, body: JSON.parse(input.body.value) as AdfDoc });
    }
    const current = pages.get(id) ?? page;
    const wantsBody = request.url?.includes("body-format=atlas_doc_format");
    return send(200, { ...reply(current), ...(wantsBody ? { body: { atlas_doc_format: { value: JSON.stringify(current.body) } } } : {}) });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    pages,
    folders,
    trash,
    settings,
    homes,
    failures,
    hooks,
    attachments,
    contents,
    requests,
    close: () => new Promise<void>((resolve) => void server.close(() => resolve())),
  };
}
