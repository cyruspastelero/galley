import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { writeLauncher } from "../src/cli/browser.js";
import { type RunningServer, startServer } from "../src/server/server.js";
import { keyOf } from "./key-of.js";

let root: string;
let server: RunningServer;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "galley-access-"));
  await mkdir(join(root, "assets"));
  await writeFile(join(root, "a.md"), "# Private\n");
  await writeFile(join(root, "assets/x.png"), "picture");
  server = await startServer(root, 0);
});
afterEach(async () => {
  await server.close();
  await rm(root, { recursive: true });
});

async function status(path: string, headers: Record<string, string> = {}, method = "GET"): Promise<number> {
  const response = await fetch(server.url + path, { method, headers, ...(method === "GET" ? {} : { body: "{}" }) });
  await response.body?.cancel();
  return response.status;
}

it.each([
  ["GET", "/api/tree"],
  ["GET", "/api/doc?path=a.md"],
  ["GET", "/api/events"],
  ["GET", "/api/confluence"],
  ["GET", "/files/assets/x.png"],
  ["PUT", "/api/doc"],
  ["POST", "/api/confluence/publish"],
])("refuses %s %s to a program that was not given the link", async (method, path) => {
  expect(await status(path, {}, method)).toBe(401);
  expect(await status(path, { "x-galley": "guess" }, method)).toBe(401);
});

it("opens the docs for the app that has the key", async () => {
  const key = keyOf(server);
  expect(await status("/api/tree", { "x-galley": key })).toBe(200);
  expect(await status(`/api/events?key=${key}`)).toBe(200);
  expect(await status(`/files/assets/x.png?key=${key}`)).toBe(200);
});

it("takes the key from the address only where a header is impossible", async () => {
  const key = keyOf(server);
  expect(await status(`/api/tree?key=${key}`)).toBe(401);
  expect(await status(`/api/confluence?key=${key}`)).toBe(401);
});

it("links to the exact address it listens on, because localhost can lead to another program", () => {
  expect(server.link).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
});

it("keeps the key in the part of the link that browsers do not send", () => {
  const link = new URL(server.link);
  expect(link.hash).toContain(keyOf(server));
  expect(link.pathname + link.search).not.toContain(keyOf(server));
});

it("never hands the key to someone who only asks for the page", async () => {
  const response = await fetch(`${server.url}/`);
  expect(response.headers.get("set-cookie")).toBeNull();
  expect(await response.text()).not.toContain(keyOf(server));
});

it("gives each run its own key", async () => {
  const next = await startServer(root, 0);
  expect(keyOf(next)).not.toBe(keyOf(server));
  await next.close();
});

it("opens the browser through a file only this account can read, so the key is not in the process list", async () => {
  const launcher = await writeLauncher(server.link);
  expect(launcher.file).not.toContain(keyOf(server));
  expect(await readFile(launcher.file, "utf8")).toContain(server.link);
  if (process.platform !== "win32") {
    expect((await stat(launcher.file)).mode & 0o777).toBe(0o600);
    expect((await stat(dirname(launcher.file))).mode & 0o777).toBe(0o700);
  }
  launcher.remove();
  await expect(readdir(dirname(launcher.file))).rejects.toThrow("ENOENT");
});
