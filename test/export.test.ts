import { execFile, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type RunningServer, startServer } from "../src/server/server.js";
import { compiled } from "./build-once.js";
import { keyOf } from "./key-of.js";

const PICTURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]);
let around: string;
let root: string;
let server: RunningServer;

const put = async (path: string, content: string | Uint8Array): Promise<void> => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
};
const filesIn = async (folder: string): Promise<string[]> => (await readdir(folder, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1)).sort();

beforeEach(async () => {
  around = await realpath(await mkdtemp(join(tmpdir(), "galley-export-")));
  root = join(around, "docs");
  await mkdir(join(around, "Downloads"), { recursive: true });
  vi.stubEnv("HOME", around);
  await put("plans.md", "# Plans\n\n[Refunds](plans/refunds.md)\n");
  await put("plans/refunds.md", "# Refunds\r\n\r\n![Flow](assets/flow%20chart.png) and [the sheet](assets/data.csv)\r\n");
  await put("plans/deep/ünïcode.md", "# Ünïcode\n\n{kept:jira macro}\n\n![Logo](../../shared/logo.png) ![Gone](gone.png)\n");
  await put("plans/assets/flow chart.png", PICTURE);
  await put("plans/assets/data.csv", "a,b\n");
  await put("plans/assets/unused.png", PICTURE);
  await put("plans/.galley/trash/old.md", "# Old\n");
  await put("shared/logo.png", PICTURE);
  await put("private.md", "# Private\n");
  await put("teams/notes.md", "# Notes\n");
  await put("teams/more/one.md", "# One\n");
  server = await startServer(root, 0);
});
afterEach(async () => {
  await server.close();
  vi.unstubAllEnvs();
  await rm(around, { recursive: true });
});

const ask = (path: string, body?: object) => fetch(server.url + path, { headers: { "x-galley": keyOf(server) }, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) });
async function unzipped(folder: string): Promise<string> {
  const response = await ask(`/api/export?folder=${encodeURIComponent(folder)}`);
  expect(response.status).toBe(200);
  const archive = join(around, "test.zip");
  await writeFile(archive, Buffer.from(await response.arrayBuffer()));
  // Another program has to accept the file and its checksums, not only this code.
  execFileSync("unzip", ["-tq", archive]);
  const target = join(around, "unzipped");
  execFileSync("unzip", ["-q", archive, "-d", target], { env: { ...process.env, LC_ALL: "en_US.UTF-8" } });
  return target;
}

describe("exporting a folder", () => {
  it("has the docs, the page above them and only the files they use", async () => {
    const target = await unzipped("plans/");
    const files = (await filesIn(target)).map((path) => path.normalize("NFC"));
    expect(files).toEqual(["plans.md", "plans/assets/data.csv", "plans/assets/flow chart.png", "plans/deep/ünïcode.md", "plans/refunds.md", "shared/logo.png"]);
    expect(await readFile(join(target, "plans/assets/flow chart.png"))).toEqual(PICTURE);
    expect(await readFile(join(target, "plans/refunds.md"))).toEqual(await readFile(join(root, "plans/refunds.md")));
  });

  it("starts at the folder itself when nothing outside it is needed", async () => {
    expect(await filesIn(await unzipped("teams"))).toEqual(["more/one.md", "notes.md"]);
  });

  it("says in words what only the Confluence page has, and leaves the doc here alone", async () => {
    const target = await unzipped("plans/deep");
    const name = (await filesIn(target)).find((path) => path.endsWith(".md"))!;
    expect(await readFile(join(target, name), "utf8")).toContain("(jira macro: only on the Confluence page)");
    expect(await readFile(join(root, "plans/deep/ünïcode.md"), "utf8")).toContain("{kept:jira macro}");
  });

  it("saves plain Markdown in Downloads, never over an earlier export", async () => {
    const first = (await (await ask("/api/export", { folder: "plans/" })).json()) as object;
    expect(first).toEqual({ path: join(around, "Downloads/plans"), docs: 3, files: 3, leftOut: 1 });
    await writeFile(join(around, "Downloads/plans/plans.md"), "mine now");
    expect(await (await ask("/api/export", { folder: "plans/" })).json()).toMatchObject({ path: join(around, "Downloads/plans 2") });
    expect(await readFile(join(around, "Downloads/plans/plans.md"), "utf8")).toBe("mine now");
    expect(await filesIn(join(around, "Downloads/plans 2"))).toHaveLength(6);
  });

  it("never takes a file from outside the docs", async () => {
    await writeFile(join(around, "secret.txt"), "secret");
    await symlink(join(around, "secret.txt"), join(root, "teams/link.txt"));
    await put("teams/notes.md", "# Notes\n\n[a](../../secret.txt) [b](link.txt) [c](../.git/config)\n");
    expect(await filesIn(await unzipped("teams"))).toEqual(["more/one.md", "notes.md"]);
  });

  it("leaves out a private file that a doc links to elsewhere in the docs, and says so", async () => {
    await put("private/salaries.csv", "name,pay\n");
    await put("teams/notes.md", "# Notes\n\n[more](../private/salaries.csv) ![x](../private/salaries.csv) ![Logo](../shared/logo.png)\n");
    const saved = await (await ask("/api/export", { folder: "teams" })).json();
    expect(saved).toMatchObject({ files: 1, leftOut: 1 });
    expect(await filesIn(join(around, "Downloads/teams"))).toEqual(["shared/logo.png", "teams/more/one.md", "teams/notes.md"]);
  });

  it("gives no name that Windows would read as another place", async () => {
    await put("teams/a\\..\\..\\evil.png", PICTURE);
    await put("teams/notes.md", "# Notes\n\n![x](a%5C..%5C..%5Cevil.png)\n");
    expect(await filesIn(await unzipped("teams"))).toEqual(["more/one.md", "notes.md"]);
    await put("teams/a\\..\\evil.md", "# Evil\n");
    const refused = await ask("/api/export?folder=teams");
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("Rename");
  });

  it("refuses a drive letter that would come first once the folder is taken off", async () => {
    await put("teams/C:evil.md", "# Evil\n");
    const refused = await ask("/api/export?folder=teams");
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("Rename");
  });

  it("leaves out a private file that a shortcut in the folder or a picture name leads to", async () => {
    await put("private/salaries.csv", "name,pay\n");
    await symlink(join(root, "private/salaries.csv"), join(root, "teams/pay.csv"));
    await symlink(join(root, "private/salaries.csv"), join(root, "teams/pay.png"));
    await symlink(join(root, "shared/logo.png"), join(root, "teams/logo.png"));
    await put("teams/notes.md", "# Notes\n\n[a](pay.csv) ![b](pay.png) ![c](logo.png)\n");
    expect(await filesIn(await unzipped("teams"))).toEqual(["logo.png", "more/one.md", "notes.md"]);
  });

  it.each(["nowhere", "shared", "../docs", ".galley", "plans/.galley"])("refuses %s, which has no docs to give", async (folder) => {
    const response = await ask(`/api/export?folder=${encodeURIComponent(folder)}`);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
  });

  it("needs the key, like everything else that reads the docs", async () => {
    expect((await fetch(`${server.url}/api/export?folder=plans`)).status).toBe(401);
  });
});

describe("galley export", () => {
  const galley = (...args: string[]) => new Promise<{ code: number; out: string }>((done) => {
    execFile("node", [compiled("cli/main.js"), ...args], { cwd: root, env: { ...process.env, XDG_CONFIG_HOME: join(around, ".config") } }, (error, out, problem) => done({ code: error ? 1 : 0, out: out + problem }));
  });

  it("makes a ZIP file here, and stops when that name is taken", async () => {
    expect((await galley("export", "plans")).out).toContain("Exported 3 docs and 3 other files");
    execFileSync("unzip", ["-tq", join(root, "plans.zip")]);
    const before = await readFile(join(root, "plans.zip"));
    expect(await galley("export", "plans")).toMatchObject({ code: 1, out: expect.stringContaining("already exists") });
    expect(await readFile(join(root, "plans.zip"))).toEqual(before);
  });

  it("writes plain files to a new folder outside the docs", async () => {
    const { out } = await galley("export", "plans", "--out", join(around, "shared-plans"), "--json");
    expect(JSON.parse(out)).toEqual({ path: join(around, "shared-plans"), docs: 3, files: 3, leftOut: ["plans/deep/gone.png"] });
    expect(await filesIn(join(around, "shared-plans"))).toHaveLength(6);
    expect(await galley("export", "plans", "--out", "copies")).toMatchObject({ code: 1, out: expect.stringContaining("outside your docs") });
  });

  it("exports all docs without a folder name", async () => {
    expect((await galley("export", "--out", join(around, "all.zip"))).out).toContain("Exported 6 docs");
  });
});
