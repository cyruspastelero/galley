import { execFile, execFileSync, spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { type Entry, thin } from "../src/server/history-limits.js";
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
  current: { version: string } | null;
  versions: { version: string; time: string; by: string; what: string; size: number }[];
}
interface Since {
  steps: { by: string; added: { line: number; text: string }[]; removed: { text: string }[] }[];
  gone: { text: string; version: string }[];
}
const look = async (path: string): Promise<string> => (JSON.parse((await galley("history", path, "--json")).out) as Listed).current!.version;
const since = async (path: string, version: string): Promise<Since> => JSON.parse((await galley("history", path, "--since", version, "--json")).out) as Since;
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
  const { out } = await galley("history", "a.md", "--restore", first.version, "--from", await look("a.md"), "--json");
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

it("says what is wrong with a request", async () => {
  await put("a.md", "one\n");
  const { code, out } = await galley("history", "a.md", "--show", "nope", "--json");
  expect(code).toBe(1);
  expect(JSON.parse(out)).toMatchObject({ error: { code: "missing" } });
  expect((await galley("history", "a.md", "--show", "x", "--restore", "y")).code).toBe(1);
  expect((await galley("history", "a.md", "--from", "x")).code).toBe(1);
  expect((await galley("history", "none.md")).code).toBe(1);
});

it("never restores over a text that the agent has not seen", async () => {
  await overwritten();
  const [seen, first] = (await listed("a.md")).map(({ version }) => version) as [string, string];
  const blind = JSON.parse((await galley("history", "a.md", "--restore", first, "--json")).out) as { error: { code: string; next: string } };
  expect(blind.error).toMatchObject({ code: "needs-from", next: "galley history a.md --json" });
  await put("a.md", "# Third\n");
  const late = await galley("history", "a.md", "--restore", first, "--from", seen, "--json");
  expect(late.code).toBe(1);
  expect(JSON.parse(late.out)).toMatchObject({ error: { code: "changed-meanwhile", next: `galley history a.md --since ${seen}` } });
  expect(await read("a.md")).toBe("# Third\n");
  expect((await galley("history", "a.md", "--restore", first, "--from", seen)).problem).toContain(`Run this next: galley history a.md --since ${seen}`);
  expect((await galley("history", "a.md", "--restore", first, "--from", await look("a.md"))).code).toBe(0);
  expect(await read("a.md")).toBe("# Mine\n\nfirst\n");
});

it("every command that reads a doc leaves a version to go back to, without the app", async () => {
  await put("b.md", "# B\n");
  for (const [index, command] of [["check", "a.md"], ["list"], ["draw", "a.md"], ["move", "b.md", "c.md"]].entries()) {
    await put("a.md", `# A\n\ntext ${index}\n\n\`\`\`mermaid\nflowchart LR\n  accTitle: One\n  a[Ask] --> b[Pay]\n\`\`\`\n`);
    await galley(...command);
    await put("a.md", "# A\n\nsomebody else\n");
    const store = await DocStore.open(root);
    const texts = await Promise.all((await store.versions("a.md")).map(async ({ id }) => (await store.version("a.md", id)).markdown));
    expect(texts.some((text) => text.includes(`text ${index}`)), command.join(" ")).toBe(true);
  }
});

it("a command that only reads works in a folder where nothing can be written", async () => {
  await put("a.md", "# A\n\ntext\n");
  await chmod(root, 0o500);
  const { code, out } = await galley("check", "a.md", "--json");
  await chmod(root, 0o700);
  expect(code).toBe(0);
  expect(JSON.parse(out)).toMatchObject({ ok: true });
});

/** What the guide says: look, edit your part of the text as it is now, check at once, then compare. */
async function follow(change: (text: string) => string): Promise<{ before: string; after: Since }> {
  const before = await look("a.md");
  await put("a.md", change(await read("a.md")));
  await galley("check", "a.md");
  return { before, after: await since("a.md", before) };
}

for (const isOpen of [false, true]) {
  it(`two agents who follow the guide see each other's edits and can get every part back, app ${isOpen ? "open" : "closed"}`, async () => {
    await put("a.md", "# Plan\n\nShared start.\n");
    const app = isOpen ? spawn("node", [resolve("dist/cli/main.js"), ".", "--no-open", "--port", "0"], { cwd: root, env: { ...env, HOME: root, XDG_CONFIG_HOME: join(root, ".config") } }) : null;
    if (app) await new Promise<void>((done) => app.stdout.on("data", (text) => String(text).includes("Ctrl+C") && done()));
    try {
      const anna = await follow((text) => `${text}\nAnna's part.\n`);
      expect(anna.after.gone).toEqual([]);
      expect(anna.after.steps.flatMap(({ added }) => added.map(({ text }) => text))).toEqual(["Anna's part."]);

      // Ben looked before Anna wrote again, and writes back the whole old doc with his own part.
      const old = await read("a.md");
      const seen = await look("a.md");
      await follow((text) => text.replace("Anna's part.", "Anna's part, now longer."));
      await put("a.md", `${old}\nBen's part.\n`);
      await galley("check", "a.md");
      const after = await since("a.md", seen);
      expect(after.steps).toHaveLength(2);
      expect(after.gone.map(({ text }) => text)).toEqual(["Anna's part, now longer."]);

      // He puts her part back by hand, and nothing of his own is lost.
      await put("a.md", (await read("a.md")).replace("Anna's part.", after.gone[0]!.text));
      expect(await read("a.md")).toBe("# Plan\n\nShared start.\n\nAnna's part, now longer.\n\nBen's part.\n");
      expect((await galley("history", "a.md", "--show", after.gone[0]!.version)).out).toContain("now longer");
    } finally {
      if (app) await new Promise((done) => (app.once("exit", done), app.kill("SIGTERM")));
    }
  }, 60_000);

  it(`nothing that was checked is ever lost when two agents write at once, app ${isOpen ? "open" : "closed"}`, async () => {
    await put("a.md", "# Plan\n");
    const app = isOpen ? spawn("node", [resolve("dist/cli/main.js"), ".", "--no-open", "--port", "0"], { cwd: root, env: { ...env, HOME: root, XDG_CONFIG_HOME: join(root, ".config") } }) : null;
    if (app) await new Promise<void>((done) => app.stdout.on("data", (text) => String(text).includes("Ctrl+C") && done()));
    const survived: string[] = [];
    try {
      await Promise.all(["Anna", "Ben"].map(async (agent) => {
        for (let turn = 0; turn < 4; turn += 1) {
          const line = `${agent} ${turn}`;
          await look("a.md");
          await put("a.md", `${await read("a.md")}\n${line}\n`);
          const { out } = await galley("history", "a.md", "--json");
          const { version } = (JSON.parse(out) as Listed).current!;
          // Only a text that was still there when its agent looked counts. The other one can be faster than that.
          if ((await galley("history", "a.md", "--show", version)).out.includes(line)) survived.push(line);
        }
      }));
      const store = await DocStore.open(root);
      const texts = await Promise.all((await store.versions("a.md")).map(async ({ id }) => (await store.version("a.md", id)).markdown));
      expect(survived.length).toBeGreaterThan(3);
      for (const line of survived) expect(texts.some((text) => text.includes(line)), line).toBe(true);
    } finally {
      if (app) await new Promise((done) => (app.once("exit", done), app.kill("SIGTERM")));
    }
  }, 60_000);
}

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

it("lists what is new and what is gone, in words too", async () => {
  await put("a.md", "---\nstatus: draft\n---\n# A\n\nkeep\n\n- one\n- two\n\nlast\n");
  const version = await look("a.md");
  expect((await galley("history", "a.md", "--since", version)).out).toBe("Nothing changed since then.\n");
  await put("a.md", "---\nstatus: final\n---\n# A\n\nlast\n\nkeep\n\n- one\n");
  const { steps, gone } = await since("a.md", version);
  expect(steps).toHaveLength(1);
  expect(steps[0]!.added).toEqual([{ line: 1, text: "---\nstatus: final\n---" }, { line: 10, text: "- one" }]);
  expect(gone.map(({ text }) => text)).toEqual(["---\nstatus: draft\n---", "- one\n- two"]);
  const { out } = await galley("history", "a.md", "--since", version);
  expect(out).toContain("  + - one");
  expect(out).toContain("Not in the doc any more:");
  await rm(join(root, "a.md"));
  expect((await since("a.md", version)).gone.map(({ text }) => text)).toContain("keep");
});

it("keeps the version an agent was told about while the reader goes on typing", async () => {
  await put("a.md", "0");
  const store = await DocStore.open(root);
  const type = async (text: string) => store.save("a.md", text, (await store.read("a.md")).hash, "edited");
  await type("1");
  await type("2");
  const version = await look("a.md");
  for (const text of ["3", "4", "5"]) await type(text);
  const folder = join(root, ".galley/history/docs");
  const [doc] = await readdir(folder);
  const entries = await Promise.all((await readdir(join(folder, doc!))).sort().map(async (name) => {
    const { held, by, size, hash } = JSON.parse(await readFile(join(folder, doc!, name), "utf8")) as Entry;
    return { id: name.replace(".json", ""), time: parseInt(name.slice(0, 9), 36), by, size, hash, ...(held ? { held } : {}) };
  }));
  const thinned = thin(entries, Date.now() + 60_000).map(({ id }) => id);
  expect(thinned.length).toBeGreaterThan(0);
  expect(thinned).not.toContain(version);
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
