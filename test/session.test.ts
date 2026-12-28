import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type RunningServer, startServer } from "../src/server/server.js";
import { signIn } from "./sign-in.js";

let root: string;
let server: RunningServer;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "galley-session-"));
  await mkdir(join(root, "assets"));
  await writeFile(join(root, "a.md"), "# Private\n");
  await writeFile(join(root, "assets/x.png"), "picture");
  server = await startServer(root, 0);
});
afterEach(async () => {
  vi.useRealTimers();
  await server.close();
  await rm(root, { recursive: true });
});

const open = (link: string): Promise<Response> => fetch(link, { redirect: "manual" });
const status = async (path: string, cookie?: string): Promise<number> =>
  (await fetch(server.url + path, { headers: { "x-galley": "1", ...(cookie ? { cookie } : {}) } })).status;

it.each(["/api/tree", "/api/doc?path=a.md", "/api/events", "/api/confluence", "/files/assets/x.png"])(
  "refuses %s to a program that was not given the link",
  async (path) => {
    expect(await status(path)).toBe(401);
    expect(await status(path, `galley-${new URL(server.url).port}=guess`)).toBe(401);
  },
);

it("refuses to publish or save for a program that was not given the link", async () => {
  for (const [method, path] of [["POST", "/api/confluence/publish"], ["PUT", "/api/doc"]] as const) {
    expect((await fetch(server.url + path, { method, headers: { "x-galley": "1" }, body: "{}" })).status).toBe(401);
  }
});

it("opens the docs for the browser that follows the link", async () => {
  const response = await open(server.browserLink());
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe("/");
  expect(response.headers.get("set-cookie")).toMatch(/; HttpOnly; SameSite=Strict/);
  expect(await status("/api/tree", await signIn(server))).toBe(200);
  expect(await status("/files/assets/x.png", await signIn(server))).toBe(200);
});

it("accepts the browser's link once, because other accounts can see it in the process list", async () => {
  const link = server.browserLink();
  expect((await open(link)).status).toBe(303);
  expect((await open(link)).status).toBe(401);
});

it("stops accepting an unused browser link after a minute", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const link = server.browserLink();
  vi.setSystemTime(Date.now() + 61_000);
  expect((await open(link)).status).toBe(401);
});

it("accepts the link in the terminal more than once", async () => {
  expect((await open(server.terminalLink)).status).toBe(303);
  expect((await open(server.terminalLink)).status).toBe(303);
});

it("gives each run its own key", async () => {
  const cookie = await signIn(server);
  const next = await startServer(root, 0);
  const renamed = cookie.replace(/^galley-\d+/, `galley-${new URL(next.url).port}`);
  expect((await fetch(`${next.url}/api/tree`, { headers: { cookie: renamed } })).status).toBe(401);
  await next.close();
});

it("asks for the x-galley header however the Confluence address is spelled", async () => {
  const cookie = await signIn(server);
  const answer = await new Promise<number>((resolve, reject) => {
    request({ host: "127.0.0.1", port: new URL(server.url).port, path: "/x/../api/confluence", headers: { host: "localhost", cookie } }, (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    }).on("error", reject).end();
  });
  expect(answer).toBe(403);
});
