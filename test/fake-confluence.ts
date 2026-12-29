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
  body: AdfDoc;
}

/** Follows the request and response fields in Atlassian's OpenAPI files for the calls Galley makes. */
export async function startFakeConfluence() {
  const pages = new Map<string, FakePage>();
  const folders = new Map<string, { title: string; parentId: string }>();
  /** Status to answer with, by path. 0 drops the connection. */
  const failures = new Map<string, number>();
  const attachments = new Map<string, string[]>();
  /** The home page of each space, by space id. */
  const homes = new Map<string, string>();
  /** Each runs once, before the first request it matches is answered: somebody working in Confluence at the same time. */
  const hooks: { method: string; path: RegExp; change: () => void }[] = [];
  const requests: { method: string; path: string; authorization: string }[] = [];
  const reply = (page: FakePage) => ({
    id: page.id,
    status: "current",
    title: page.title,
    spaceId: page.spaceId,
    authorId: page.authorId ?? "me-1",
    parentId: page.parentId ?? null,
    version: { number: page.version },
    _links: { webui: `/spaces/ENG/pages/${page.id}` },
  });
  const childrenOf = (id: string) => [
    ...[...pages.values()].filter((page) => page.parentId === id).map((page) => ({ id: page.id, title: page.title, type: "page", status: "current" })),
    ...[...folders].filter(([, folder]) => folder.parentId === id).map(([key, folder]) => ({ id: key, title: folder.title, type: "folder", status: "current" })),
  ];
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
    const failure = failures.get(path);
    if (failure === 0) return void request.socket.destroy();
    if (failure !== undefined) return send(failure, {});
    const id = /\/(?:pages|content)\/(\d+)/.exec(path)?.[1] ?? "";
    const page = pages.get(id);
    if (path === "/wiki/rest/api/user/current") return send(200, { type: "known", accountId: "me-1", displayName: "Sam Reyes", personalSpace: { key: "7" } });
    if (request.method === "POST" && path === "/wiki/api/v2/pages") {
      const input = JSON.parse(raw) as { title: string; spaceId: string; parentId?: string; body: { value: string } };
      const created = { ...input, id: String(100 + pages.size), version: 1, body: JSON.parse(input.body.value) as AdfDoc };
      pages.set(created.id, created);
      return send(200, reply(created));
    }
    const space = (key: string) => ({ id: key, key, name: key, homepageId: homes.get(key) ?? null });
    const query = new URL(request.url ?? "", "http://localhost").searchParams;
    if (path === "/wiki/api/v2/spaces") return send(200, { results: [space(query.get("keys") ?? "7")], _links: {} });
    const spaceOnly = /^\/wiki\/api\/v2\/spaces\/([^/]+)$/.exec(path)?.[1];
    if (spaceOnly) return send(200, space(spaceOnly));
    const spaceId = /^\/wiki\/api\/v2\/spaces\/([^/]+)\/pages$/.exec(path)?.[1];
    if (spaceId) {
      const title = new URL(request.url ?? "", "http://localhost").searchParams.get("title");
      const matches = [...pages.values()].filter((item) => item.spaceId === spaceId && (title === null || item.title === title) && (query.get("depth") !== "root" || !item.parentId));
      return send(200, { results: matches.map(reply), _links: {} });
    }
    if (path.endsWith("/direct-children")) return send(200, { results: childrenOf(path.split("/").at(-2) ?? ""), _links: {} });
    if (path === "/media/file") return void response.writeHead(200).end("picture bytes");
    if (path.endsWith("/download")) return void response.writeHead(302, { location: `http://localhost:${request.socket.localPort}/media/file` }).end();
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
    homes,
    failures,
    hooks,
    attachments,
    requests,
    close: () => new Promise<void>((resolve) => void server.close(() => resolve())),
  };
}
