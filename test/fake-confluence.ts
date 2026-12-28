import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { AdfDoc } from "../src/confluence/adf.js";

export interface FakePage {
  id: string;
  title: string;
  spaceId: string;
  parentId?: string;
  version: number;
  body: AdfDoc;
}

/** Follows the request and response fields in Atlassian's OpenAPI files for the calls Galley makes. */
export async function startFakeConfluence() {
  const pages = new Map<string, FakePage>();
  const attachments = new Map<string, string[]>();
  const requests: { method: string; path: string; authorization: string }[] = [];
  const reply = (page: FakePage) => ({
    id: page.id,
    status: "current",
    title: page.title,
    spaceId: page.spaceId,
    authorId: "me-1",
    version: { number: page.version },
    _links: { webui: `/spaces/ENG/pages/${page.id}` },
  });
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString("latin1");
    const path = (request.url ?? "").split("?")[0] ?? "";
    requests.push({ method: request.method ?? "", path, authorization: request.headers.authorization ?? "" });
    const send = (status: number, body: unknown): void => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const id = /\/(?:pages|content)\/(\d+)/.exec(path)?.[1] ?? "";
    const page = pages.get(id);
    if (path === "/wiki/rest/api/user/current") return send(200, { type: "known", accountId: "me-1", displayName: "Sam Reyes" });
    if (request.method === "POST" && path === "/wiki/api/v2/pages") {
      const input = JSON.parse(raw) as { title: string; spaceId: string; parentId?: string; body: { value: string } };
      const created = { ...input, id: String(100 + pages.size), version: 1, body: JSON.parse(input.body.value) as AdfDoc };
      pages.set(created.id, created);
      return send(200, reply(created));
    }
    if (!page) return send(404, { errors: [{ title: "Not found" }] });
    if (path.endsWith("/child/attachment")) {
      if (request.headers["x-atlassian-token"] !== "nocheck") return send(403, {});
      attachments.set(id, [...(attachments.get(id) ?? []), /filename="([^"]+)"/.exec(raw)?.[1] ?? ""]);
      return send(200, { results: [] });
    }
    if (path.endsWith("/attachments")) {
      return send(200, { results: (attachments.get(id) ?? []).map((title) => ({ id: `att-${title}`, title, fileId: `file-${title}` })), _links: {} });
    }
    if (request.method === "PUT") {
      const input = JSON.parse(raw) as { title: string; version: { number: number }; body: { value: string } };
      if (input.version.number !== page.version + 1) return send(409, {});
      pages.set(id, { ...page, title: input.title, version: input.version.number, body: JSON.parse(input.body.value) as AdfDoc });
    }
    return send(200, reply(pages.get(id) ?? page));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    pages,
    attachments,
    requests,
    close: () => new Promise<void>((resolve) => void server.close(() => resolve())),
  };
}
