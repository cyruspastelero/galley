import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { compiled } from "./build-once.js";

const command = compiled("cli/main.js");
const started = new Set<ChildProcess>();
let home: string;
const docs = "Docs here";
const folder = docs + "/confluence/Résumé #1%";
const doc = folder + "/Next steps.md";

beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "galley-links-")));
  await mkdir(join(home, folder), { recursive: true });
  await writeFile(join(home, doc), "# Next steps");
});

async function stop(child: ChildProcess, signal: NodeJS.Signals = "SIGTERM") {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const done = once(child, "exit");
  child.kill(signal);
  await done;
}

afterEach(async () => {
  await Promise.all([...started].map((child) => stop(child)));
  started.clear();
  await rm(home, { recursive: true, force: true });
});

/** Wait for the serving process to be ready, or the command to return. */
function galley(...args: string[]) {
  const child = spawn(process.execPath, [command, ...args], {
    cwd: home,
    env: { ...process.env, XDG_CONFIG_HOME: join(home, ".config"), HOME: home, TMPDIR: home },
  });
  started.add(child);
  return new Promise<{ child: ChildProcess; out: string; code: number | null }>((done, fail) => {
    let out = "";
    child.stdout.on("data", (chunk) => {
      out += String(chunk);
      if (out.includes("Ctrl+C")) done({ child, out, code: null });
    });
    child.once("error", fail);
    child.once("close", (code) => done({ child, out, code }));
  });
}

const open = (folder = docs, port = "0") => galley(folder, "--no-open", "--port", port);
const originOf = (out: string) => /http:\/\/127\.0\.0\.1:\d+/.exec(out)?.[0];

it("returns private-key-free links on the actual port for nested docs, folders and the root", async () => {
  const app = await open();
  expect(app.out.includes("#key=")).toBe(false);
  const origin = originOf(app.out);
  expect(origin).toBeDefined();
  const launcher = fileURLToPath(/file:\/\/\S+/.exec(app.out)![0]);
  if (process.platform !== "win32") expect((await stat(launcher)).mode & 0o777).toBe(0o600);
  expect((await readFile(launcher, "utf8")).includes("#key=")).toBe(true);
  const result = await galley("link", doc, "--json");
  expect(result.code).toBe(0);
  const page = JSON.parse(result.out) as { url: string; path: string };
  const url = new URL(page.url);
  expect(url.origin).toBe(origin);
  expect(url.search).toMatch(/^\?workspace=[a-f0-9]{24}$/);
  expect(page.path).toBe("confluence/Résumé #1%/Next steps.md");
  expect(url.hash).toBe("#/confluence/R%C3%A9sum%C3%A9%20%231%25/Next%20steps.md");
  const ref = JSON.parse((await galley("link", folder, "--json")).out);
  expect(ref.localId).toMatch(/^file:\/\/.*\/R%C3%A9sum%C3%A9%20%231%25\/$/);
  expect((await galley("link", ref.localId)).out.trim()).toBe(ref.url);
  expect((await galley("link", JSON.parse(result.out).localId)).out.trim()).toBe(page.url);
  expect((await galley("link", folder)).out.trim()).toBe(origin + "/" + url.search + "#/confluence/R%C3%A9sum%C3%A9%20%231%25/");
  expect((await galley("link", docs)).out.trim()).toBe(origin + "/" + url.search + "#/");
  await stop(app.child);
  await expect(stat(launcher)).rejects.toMatchObject({ code: "ENOENT" });
}, 60_000);

it("reuses a running app through simultaneous and nested opens, even with an explicit port", async () => {
  const apps = await Promise.all([open(), open()]);
  expect(apps.map(({ code }) => code).filter((code) => code === null)).toHaveLength(1);
  const origin = originOf(apps[0]!.out);
  expect(origin).toBeDefined();
  expect(originOf(apps[1]!.out)).toBe(origin);
  const nested = await open(folder, "12345");
  expect(nested.code).toBe(0);
  expect(originOf(nested.out)).toBe(origin);
  expect(nested.out.includes("#key=")).toBe(false);
}, 60_000);

it("refuses a dead app on a reused port, then starts a fresh instance for the original root", async () => {
  const first = await open();
  const original = await galley("link", doc);
  expect(original.code).toBe(0);
  const port = new URL(original.out.trim()).port;
  const id = new URL(original.out.trim()).searchParams.get("workspace");
  const record = join(home, ".config/galley/running", id + ".json");
  const metadata = JSON.parse(await readFile(record, "utf8")) as Record<string, unknown>;
  expect(Object.keys(metadata).sort()).toEqual(["instance", "launcher", "pid", "port"]);
  await stop(first.child, "SIGKILL");
  await mkdir(join(home, "other"));
  const other = await open("other", port);
  expect(other.code).toBeNull();
  // A new app can inherit both a port and a recycled PID.
  await writeFile(record, JSON.stringify({ ...metadata, pid: other.child.pid }));
  const stale = await fetch(original.out.trim());
  expect(stale.status).toBe(409);
  await stale.body?.cancel();
  const missing = await galley("link", doc, "--json");
  expect(missing.code).toBe(1);
  expect(JSON.parse(missing.out)).toMatchObject({ error: { code: "not-running", next: expect.stringContaining("galley ") } });
  const fresh = await open();
  expect(fresh.code).toBeNull();
  expect(originOf(fresh.out)).not.toBe(originOf(other.out));
  expect(originOf((await galley("link", doc)).out)).toBe(originOf(fresh.out));
}, 60_000);

it("gives an actionable start command instead of opening a second app for a link", async () => {
  const result = await galley("link", doc, "--json");
  expect(result.code).toBe(1);
  expect(JSON.parse(result.out)).toMatchObject({ error: { code: "not-running", next: expect.stringContaining("galley ") } });
  await open();
  await writeFile(join(home, docs, "AGENTS.md"), "# Rules");
  expect((await galley("link", docs + "/AGENTS.md")).code).toBe(1);
  expect((await galley("link", docs + "/missing.md")).code).toBe(1);
}, 60_000);
