import { execFile, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { DocStore } from "../src/server/store.js";

let root: string;
beforeAll(() => void execFileSync("node", ["node_modules/typescript/bin/tsc", "-p", "tsconfig.build.json"]), 60_000);
beforeEach(async () => void (root = await realpath(await mkdtemp(join(tmpdir(), "galley-history-cli-")))));
afterEach(() => rm(root, { recursive: true }));

const env = { ...process.env, GALLEY_CONFLUENCE_SITE: "", GALLEY_CONFLUENCE_EMAIL: "", GALLEY_CONFLUENCE_TOKEN: "" };
function node(...args: string[]): Promise<{ code: number; out: string; problem: string }> {
  return new Promise((done) => {
    execFile("node", args, { cwd: root, env: { ...env, HOME: root, XDG_CONFIG_HOME: join(root, ".config") } }, (error, out, problem) => done({ code: error ? 1 : 0, out, problem }));
  });
}
const galley = (...args: string[]) => node(resolve("dist/cli/main.js"), ...args);
const put = (path: string, text: string): Promise<void> => writeFile(join(root, path), text);
const read = (path: string): Promise<string> => readFile(join(root, path), "utf8");
interface Listed {
  versions: { version: string; time: string; by: string; what: string; size: number }[];
}
const listed = async (path: string): Promise<Listed["versions"]> => (JSON.parse((await galley("history", path, "--json")).out) as Listed).versions;

/** As the open app sees two agents write over each other. */
async function overwritten(): Promise<void> {
  const store = await DocStore.open(root);
  for (const text of ["# Mine\n\nfirst\n", "# Theirs\n\nsecond\n"]) {
    await put("a.md", text);
    await store.noteDisk("a.md");
  }
}

it("an agent finds the text that another one wrote over, without touching the doc", async () => {
  await overwritten();
  const versions = await listed("a.md");
  expect(versions.map(({ by, what }) => [by, what])).toEqual([["disk", "Changed on disk"], ["found", "First seen by Galley"]]);
  expect((await galley("history", "a.md")).out).toContain(versions[1]!.version);
  expect((await galley("history", "a.md", "--show", versions[1]!.version)).out).toBe("# Mine\n\nfirst\n");
  expect(JSON.parse((await galley("history", "a.md", "--show", versions[1]!.version, "--json")).out)).toMatchObject({ by: "found", markdown: "# Mine\n\nfirst\n" });
  expect(await read("a.md")).toBe("# Theirs\n\nsecond\n");
});

it("restores a version, keeps the replaced text and says where it is", async () => {
  await overwritten();
  await put("a.md", "written just now\n");
  const first = (await listed("a.md")).at(-1)!;
  const { out } = await galley("history", "a.md", "--restore", first.version, "--json");
  expect(await read("a.md")).toBe("# Mine\n\nfirst\n");
  const { replaced } = JSON.parse(out) as { replaced: string };
  expect((await galley("history", "a.md", "--show", replaced)).out).toBe("written just now\n");
  expect((await listed("a.md"))[0]?.what).toBe("Restored");
});

it("follows a move by command, and brings back a doc that is gone", async () => {
  await put("a.md", "one\n");
  await galley("move", "a.md", "plans/b.md");
  await rm(join(root, "plans/b.md"));
  const versions = await listed("plans/b.md");
  expect(versions.map(({ what }) => what)).toEqual(["Deleted on disk", "Moved here from a.md", "First seen by Galley"]);
  await galley("history", "plans/b.md", "--restore", versions[0]!.version);
  expect(await read("plans/b.md")).toBe("one\n");
});

it("says so when there is nothing yet, or no such version", async () => {
  await put("a.md", "one\n");
  expect((await galley("history", "a.md")).out).toContain("no versions");
  const { code, out } = await galley("history", "a.md", "--show", "nope", "--json");
  expect(code).toBe(1);
  expect(JSON.parse(out)).toMatchObject({ error: { code: "missing" } });
  expect((await galley("history", "a.md", "--show", "x", "--restore", "y")).code).toBe(1);
  expect((await galley("history", "none.md")).code).toBe(1);
});

it("prints the exact text for a file or for JSON, also with hidden characters", async () => {
  const text = "a\u202eb\u0007\r\nno line at the end";
  await put("a.md", text);
  await (await DocStore.open(root)).noteDisk("a.md");
  const [version] = await listed("a.md");
  expect((await galley("history", "a.md", "--show", version!.version)).out).toBe(text);
  const { out } = await galley("history", "a.md", "--show", version!.version, "--json");
  expect(out).not.toContain("\u202e");
  expect((JSON.parse(out) as { markdown: string }).markdown).toBe(text);
});

it("still moves a doc when the history cannot be written, and says so once", async () => {
  await put("a.md", "one\n");
  await put(".galley", "in the way");
  const { code, problem } = await galley("move", "a.md", "b.md");
  expect(code).toBe(0);
  expect(problem.match(/cannot be kept/g)).toHaveLength(1);
  expect(await read("b.md")).toBe("one\n");
});

it("loses nothing when many processes write at once", async () => {
  const script = `
    import { DocStore } from ${JSON.stringify(resolve("dist/server/store.js"))};
    const [root, agent] = process.argv.slice(1);
    const { history } = await DocStore.open(root);
    for (let turn = 0; turn < 15; turn += 1) await history.seen(root + "/a.md", "agent " + agent + " turn " + turn);
  `;
  const runs = await Promise.all(Array.from({ length: 6 }, (_, agent) => node("--input-type=module", "-e", script, root, String(agent))));
  expect(runs.map(({ problem }) => problem).join("")).toBe("");
  const store = await DocStore.open(root);
  const texts = await Promise.all((await store.versions("a.md")).map(async ({ id }) => (await store.version("a.md", id)).markdown));
  for (let agent = 0; agent < 6; agent += 1) for (let turn = 0; turn < 15; turn += 1) expect(texts).toContain(`agent ${agent} turn ${turn}`);
}, 60_000);

it("uses the history of the docs folder from any folder", async () => {
  await mkdir(join(root, "docs/plans"), { recursive: true });
  await put("docs/plans/a.md", "one\n");
  await (await DocStore.open(join(root, "docs"))).noteDisk("plans/a.md");
  expect(await listed("docs/plans/a.md")).toHaveLength(1);
  await galley("move", "docs/plans/a.md", "docs/b.md");
  expect((await listed("docs/b.md")).map(({ by }) => by)).toEqual(["moved", "found"]);
});
