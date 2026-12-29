import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Doc, DocEvent } from "../src/core/types.js";
import { type RunningServer, startServer } from "../src/server/server.js";
import { keyOf } from "./key-of.js";

let base: string;
let root: string;
let server: RunningServer;
let key: string;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "galley-"));
  root = join(base, "docs");
  await mkdir(join(root, "plans"), { recursive: true });
  await writeFile(join(root, "plans/a.md"), "# Alpha\n\nFirst\n");
  await writeFile(join(base, "secret.md"), "# Secret");
  server = await startServer(root, 0);
  key = keyOf(server);
});
afterEach(async () => {
  await server.close();
  await rm(base, { recursive: true });
});

const get = (path: string): Promise<Response> => fetch(server.url + path, { headers: { "x-galley": key } });
const send = (method: string, path: string, body: unknown): Promise<Response> =>
  fetch(server.url + path, { method, headers: { "x-galley": key }, body: JSON.stringify(body) });
const readDoc = async (path: string): Promise<Doc> => (await get(`/api/doc?path=${path}`)).json() as Promise<Doc>;

/** fetch() does not allow setting Host or sending a raw path. */
function rawStatus(path: string, headers: Record<string, string>, method = "GET"): Promise<number> {
  return new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port: new URL(server.url).port, path, headers: { "x-galley": key, ...headers }, method }, (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    }).on("error", reject).end();
  });
}

describe("docs", () => {
  it("rejects a link when a different workspace takes the port", async () => {
    const { workspace } = (await (await get("/api/state")).json()) as { workspace: string };
    expect(workspace).toMatch(/^[0-9a-f]{24}$/);
    const next = await startServer(base, 0);
    try {
      const wrong = await fetch(next.url + "/?workspace=" + workspace + "#/plans/a.md");
      expect(wrong.status).toBe(409);
      expect(await wrong.text()).toMatch(/folder/);
    } finally {
      await next.close();
    }
  });

  it("lists docs but not agent files or hidden folders", async () => {
    await writeFile(join(root, "AGENTS.md"), "# Rules");
    await mkdir(join(root, ".galley"), { recursive: true });
    await writeFile(join(root, ".galley/x.md"), "# Hidden");
    const { docs } = (await (await get("/api/tree")).json()) as { docs: Doc[] };
    expect(docs.map(({ path, title }) => [path, title])).toEqual([["plans/a.md", "Alpha"]]);
  });

  it("creates a doc from a template and never replaces an existing one", async () => {
    const created = await send("POST", "/api/doc", { path: "new/refund-plan.md", template: "plan" });
    expect(created.status).toBe(201);
    expect(((await created.json()) as Doc).title).toBe("Refund plan");
    expect((await send("POST", "/api/doc", { path: "plans/a.md" })).status).toBe(409);
    expect(await readFile(join(root, "plans/a.md"), "utf8")).toContain("First");
  });

  it("refuses to save over a change made by someone else", async () => {
    const opened = await readDoc("plans/a.md");
    await writeFile(join(root, "plans/a.md"), "# Alpha\n\nAgent edit\n");
    const response = await send("PUT", "/api/doc", { path: "plans/a.md", markdown: "mine", baseHash: opened.hash });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { current: Doc }).current.markdown).toContain("Agent edit");
    expect(await readFile(join(root, "plans/a.md"), "utf8")).toContain("Agent edit");
  });

  it("lets only one of two saves from the same version win", async () => {
    const { hash } = await readDoc("plans/a.md");
    const saves = ["one", "two"].map((markdown) => send("PUT", "/api/doc", { path: "plans/a.md", markdown, baseHash: hash }));
    expect((await Promise.all(saves)).map((response) => response.status).sort()).toEqual([200, 409]);
  });

  it("refuses an old tab's save when a different folder reuses the port and the same template", async () => {
    const { path, hash, markdown } = await readDoc("plans/a.md");
    const { root: here } = (await (await get("/api/state")).json()) as { root: string };
    const save = (folder: string) =>
      fetch(server.url + "/api/doc", {
        method: "PUT",
        headers: { "x-galley": key, "x-galley-root": encodeURIComponent(folder) },
        body: JSON.stringify({ path, markdown: "Typed in another folder", baseHash: hash }),
      });
    const refused = await save(join(base, "other docs"));
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "wrong-root" });
    expect((await readDoc(path)).markdown).toBe(markdown);
    expect((await save(here)).status).toBe(200);
  });

  it("keeps the key of unchanged blocks when another block changes", async () => {
    const before = await readDoc("plans/a.md");
    await writeFile(join(root, "plans/a.md"), "# Alpha\n\nNew\n\nFirst\n");
    const after = await readDoc("plans/a.md");
    const known = new Set(before.blocks.map((block) => block.key));
    expect(after.blocks.filter((block) => !known.has(block.key)).map((block) => block.html)).toEqual(["<p>New</p>"]);
  });

  it("moves a trashed doc aside instead of deleting it", async () => {
    const { trashedTo } = (await (await send("POST", "/api/trash", { path: "plans/a.md" })).json()) as { trashedTo: string };
    expect(await readFile(join(root, trashedTo), "utf8")).toContain("First");
    expect((await get("/api/doc?path=plans/a.md")).status).toBe(404);
  });

  it("does not rename over another doc", async () => {
    await writeFile(join(root, "b.md"), "# Bravo");
    expect((await send("POST", "/api/rename", { from: "b.md", to: "plans/a.md" })).status).toBe(409);
    expect((await send("POST", "/api/rename", { from: "b.md", to: "moved/b.md" })).status).toBe(200);
  });

  it("finds text with its line number", async () => {
    const { results } = (await (await get("/api/search?q=first")).json()) as { results: unknown[] };
    expect(results).toEqual([{ path: "plans/a.md", title: "Alpha", matches: [{ line: 3, text: "First" }] }]);
  });

  it("announces a file an agent writes", async () => {
    const reader = (await get(`/api/events?key=${key}`)).body!.pipeThrough(new TextDecoderStream()).getReader();
    await reader.read();
    await writeFile(join(root, "plans/agent.md"), "# From an agent");
    const { value } = await reader.read();
    expect(JSON.parse(value!.replace("data: ", "")) as DocEvent).toEqual({ type: "added", path: "plans/agent.md" });
    await reader.cancel();
  });
});

describe("staying inside the folder", () => {
  it.each(["../secret.md", "plans/../../secret.md", "/etc/hosts.md", ".galley/x.md", "plans//a.md", "notes.txt"])(
    "refuses the path %s",
    async (path) => {
      expect((await get(`/api/doc?path=${encodeURIComponent(path)}`)).status).toBe(400);
      expect((await send("POST", "/api/doc", { path })).status).toBe(400);
    },
  );

  it("refuses symlinks that lead outside, for reading, writing and pictures", async () => {
    await symlink(join(base, "secret.md"), join(root, "link.md"));
    await symlink(base, join(root, "out"));
    expect((await get("/api/doc?path=link.md")).status).toBe(400);
    expect((await get(`/files/out/secret.md?key=${key}`)).status).toBe(400);
    expect((await send("POST", "/api/doc", { path: "out/new.md" })).status).toBe(400);
    expect(((await (await get("/api/tree")).json()) as { docs: Doc[] }).docs).toHaveLength(1);
  });

  it("refuses encoded traversal in file addresses", async () => {
    expect(await rawStatus(`/files/%2e%2e%2fsecret.md?key=${key}`, { host: "localhost" })).toBe(400);
    expect(await rawStatus("/%2e%2e/%2e%2e/package.json", { host: "localhost" })).toBe(404);
  });
});

describe("requests from elsewhere", () => {
  it("refuses other hosts, other origins and requests without the key", async () => {
    expect(await rawStatus("/api/tree", { host: "evil.example" })).toBe(403);
    expect(await rawStatus("/api/tree", { host: "localhost", origin: "https://evil.example" })).toBe(403);
    expect(await rawStatus("/api/tree", { host: "localhost", origin: "null" })).toBe(403);
    expect(await rawStatus("/api/trash", { host: "localhost", "x-galley": "1" }, "POST")).toBe(401);
    expect(await rawStatus("/x/../api/confluence/spaces", { host: "localhost", "x-galley": "1" })).toBe(401);
  });
});
