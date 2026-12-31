import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Arrangement } from "../src/core/arrange.js";
import { type RunningServer, startServer } from "../src/server/server.js";
import { keyOf } from "./key-of.js";

let root: string;
let server: RunningServer;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "galley-arrange-")));
  await put("plans.md", "# Plans\n");
  await put("plans/a.md", "# A\n\nSee [the guide](../guide.md).\n");
  await put("plans/b.md", "# B\n");
  await put("guide.md", "# Guide\n\nStart with [A](plans/a.md).\n");
  await put("notes/one.md", "# One\n");
  await put("notes/deep/two.md", "# Two\n\nBack to [the guide](../../guide.md).\n");
  await put("team/index.md", "# Team\n");
  await put("team/people.md", "# People\n");
  server = await startServer(root, 0);
});
afterEach(async () => {
  await server.close();
  await rm(root, { recursive: true });
});

async function put(path: string, text: string) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
}
const text = (path: string) => readFile(join(root, path), "utf8");
const exists = (path: string) => access(join(root, path)).then(() => true, () => false);
const send = async (action: string, body: object) => {
  const response = await fetch(`${server.url}/api/${action}`, { method: "POST", headers: { "x-galley": keyOf(server) }, body: JSON.stringify(body) });
  return { status: response.status, body: (await response.json()) as { path?: string; error?: string } };
};
const arrange = (item: string, into: string, order: string[]) => send("arrange", { item, into, order });
const tree = async () =>
  (await (await fetch(`${server.url}/api/tree`, { headers: { "x-galley": keyOf(server) } })).json()) as { docs: { path: string }[]; arranged: Arrangement };

it("remembers a new order after a restart, without touching a file", async () => {
  const before = await text("guide.md");
  expect(await arrange("guide.md", "", ["guide.md", "team/index.md", "plans.md", "notes/"])).toEqual({ status: 200, body: { path: "guide.md" } });
  await server.close();
  server = await startServer(root, 0);
  expect((await tree()).arranged).toEqual({ "": ["guide.md", "team/index.md", "plans.md", "notes/"] });
  expect(await text("guide.md")).toBe(before);
  expect(await exists(".galley/arranged.json")).toBe(false);
});

it("moves a page with the pages under it, and links keep working both ways", async () => {
  const { body } = await arrange("plans.md", "notes/", ["notes/one.md", "plans.md", "notes/deep/"]);
  expect(body).toEqual({ path: "notes/plans.md" });
  expect(await exists("plans/a.md")).toBe(false);
  expect(await text("notes/plans/a.md")).toContain("(../../guide.md)");
  expect(await text("guide.md")).toContain("(notes/plans/a.md)");
  expect((await tree()).arranged).toEqual({ "notes/": ["notes/one.md", "notes/plans.md", "notes/deep/"] });
});

it("moves a folder without a page, and a folder whose page is its index", async () => {
  expect((await arrange("notes/", "plans/", ["plans/a.md", "notes/", "plans/b.md"])).body).toEqual({ path: "plans/notes/" });
  expect(await text("plans/notes/deep/two.md")).toContain("(../../../guide.md)");
  expect((await arrange("team/index.md", "plans/", ["team/index.md"])).body).toEqual({ path: "plans/team/index.md" });
  expect(await exists("plans/team/people.md")).toBe(true);
  expect(await exists("team/index.md")).toBe(false);
});

it("keeps the order inside a folder that moves or gets another name", async () => {
  await arrange("plans/b.md", "plans/", ["plans/b.md", "plans/a.md"]);
  await arrange("plans.md", "", ["plans.md", "guide.md"]);
  expect((await send("rename", { from: "plans.md", to: "roadmap.md" })).status).toBe(200);
  expect((await tree()).arranged).toEqual({ "roadmap/": ["roadmap/b.md", "roadmap/a.md"], "": ["roadmap.md", "guide.md"] });
  await arrange("roadmap.md", "notes/", ["roadmap.md"]);
  expect((await tree()).arranged).toEqual({ "notes/roadmap/": ["notes/roadmap/b.md", "notes/roadmap/a.md"], "": ["guide.md"], "notes/": ["notes/roadmap.md"] });
});

it("never replaces a doc or merges two folders", async () => {
  await put("notes/guide.md", "# Mine\n");
  await put("notes/plans/other.md", "# Other\n");
  expect((await arrange("guide.md", "notes/", ["guide.md"])).status).toBe(409);
  expect((await arrange("plans.md", "notes/", ["plans.md"])).status).toBe(409);
  expect(await text("notes/guide.md")).toBe("# Mine\n");
  expect(await text("guide.md")).toContain("# Guide");
  expect(await exists("plans/a.md")).toBe(true);
  expect((await tree()).arranged).toEqual({});
});

it("refuses a place inside the item itself, outside the folder, or an order that leaves the item out", async () => {
  for (const [item, into, order] of [
    ["plans.md", "plans/", ["plans.md"]],
    ["notes/", "notes/deep/", ["notes/"]],
    ["guide.md", "../", ["guide.md"]],
    ["guide.md", ".galley/", ["guide.md"]],
    ["guide.md", "notes", ["guide.md"]],
    ["guide.md", "notes/", []],
  ] as [string, string, string[]][]) {
    expect((await arrange(item, into, order)).status, `${item} into ${into}`).toBe(400);
  }
  expect((await send("arrange", { item: "guide.md", into: "", order: "guide.md" })).status).toBe(400);
  expect((await arrange("missing.md", "notes/", ["missing.md"])).status).toBe(404);
  expect((await tree()).arranged).toEqual({});
  expect(await exists("guide.md")).toBe(true);
});
