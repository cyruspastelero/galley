import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { update } from "../src/cli/update.js";
import { VERSION } from "../src/server/server.js";

const NEWER = "999.0.0";
const DOWNLOAD = `https://github.com/cyruspastelero/galley/releases/download/v${NEWER}/galley-docs-${NEWER}.tgz`;
let root: string;
let installed: string;
let output: string;

/** Stands in for npm. It knows one global folder, writes down what it was asked and "installs" by changing the version. */
async function fakeNpm(installs = NEWER, exitCode = 0) {
  const script = `#!${process.execPath}
const { appendFileSync, writeFileSync } = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "root") { console.log(${JSON.stringify(join(root, "global"))}); process.exit(0); }
appendFileSync(${JSON.stringify(join(root, "asked"))}, JSON.stringify({ args, token: process.env.GALLEY_CONFLUENCE_TOKEN ?? null, cwd: process.cwd() }) + "\\n");
console.log("npm says something");
if (${exitCode}) process.exit(${exitCode});
writeFileSync(${JSON.stringify(join(root, "global/galley-docs/package.json"))}, JSON.stringify({ version: ${JSON.stringify(installs)} }));
`;
  await mkdir(join(root, "bin"), { recursive: true });
  await writeFile(join(root, "bin/npm"), script);
  await chmod(join(root, "bin/npm"), 0o755);
}

const latestIs = (location: string | null, status = 302) =>
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status, headers: location ? { location } : {} })));
const asked = () => readFile(join(root, "asked"), "utf8").then((text) => text.trim().split("\n").map((line) => JSON.parse(line)), () => []);

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "galley-update-")));
  installed = join(root, "global/galley-docs");
  await mkdir(installed, { recursive: true });
  await writeFile(join(installed, "package.json"), JSON.stringify({ version: VERSION }));
  await fakeNpm();
  vi.stubEnv("PATH", join(root, "bin") + delimiter + process.env["PATH"]);
  vi.stubEnv("GALLEY_CONFLUENCE_TOKEN", "secret");
  latestIs(`https://github.com/cyruspastelero/galley/releases/tag/v${NEWER}`);
  output = "";
  vi.spyOn(process.stdout, "write").mockImplementation((text) => ((output += String(text)), true));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

it("installs the newest release and says to restart, without giving npm the Confluence token or the current folder", async () => {
  await update(false, installed);
  expect(await asked()).toEqual([{ args: ["install", "-g", "--no-audit", "--no-fund", DOWNLOAD], token: null, cwd: await realpath(dirname(process.execPath)) }]);
  expect(output).toContain(`Updated Galley from ${VERSION} to ${NEWER}`);
  expect(output).toContain("restart");
});

it("prints only one JSON object for an agent", async () => {
  await update(true, installed);
  expect(JSON.parse(output)).toEqual({ updated: true, from: VERSION, version: NEWER });
});

it("changes nothing when this is already the newest version, or a later one", async () => {
  for (const version of [VERSION, "0.0.1"]) {
    output = "";
    latestIs(`https://github.com/cyruspastelero/galley/releases/tag/v${version}`);
    await update(true, installed);
    expect(JSON.parse(output)).toEqual({ updated: false, from: VERSION, version: VERSION });
  }
  expect(await asked()).toEqual([]);
});

it("leaves a copy that runs from source alone, also when npm links to it, and says how to update it", async () => {
  const source = join(root, "source");
  await mkdir(join(source, ".git"), { recursive: true });
  await rm(installed, { recursive: true });
  await symlink(source, installed, "dir");
  await expect(update(false, source)).rejects.toThrow(/source.*git pull.*pnpm install.*pnpm build/s);
  expect(await asked()).toEqual([]);
});

it("does not install a second copy when this one was not installed with npm install -g", async () => {
  const other = join(root, "project/node_modules/galley-docs");
  await mkdir(other, { recursive: true });
  await expect(update(false, other)).rejects.toThrow(DOWNLOAD);
  expect(await asked()).toEqual([]);
});

it("never hands npm an address made from an unexpected answer", async () => {
  for (const location of [null, "https://github.com/login", "https://example.org/releases/tag/v999.0.0", "https://github.com/cyruspastelero/galley/releases/tag/v9.0.0;id", "https://github.com/cyruspastelero/galley/releases/tag/v9.0.0-beta"]) {
    latestIs(location);
    await expect(update(false, installed)).rejects.toMatchObject({ code: "failed" });
  }
  vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
  await expect(update(false, installed)).rejects.toThrow("Could not reach GitHub");
  expect(await asked()).toEqual([]);
});

it("does not claim success when npm fails or the version did not change", async () => {
  await fakeNpm(NEWER, 1);
  await expect(update(false, installed)).rejects.toMatchObject({ code: "failed", next: `npm install -g ${DOWNLOAD}` });
  await fakeNpm(VERSION);
  await expect(update(false, installed)).rejects.toMatchObject({ code: "failed" });
  expect(output).not.toContain("Updated");
});
