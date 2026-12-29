import { execFile, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { describeError, printable } from "../src/cli/output.js";
import { PublishError } from "../src/confluence/publish.js";

const COMMAND = resolve("dist/cli/main.js");
let root: string;
beforeEach(async () => void (root = await mkdtemp(join(tmpdir(), "galley-cli-"))));
afterEach(() => rm(root, { recursive: true }));

const env = { ...process.env, GALLEY_CONFLUENCE_SITE: "", GALLEY_CONFLUENCE_EMAIL: "", GALLEY_CONFLUENCE_TOKEN: "" };
// The command is tested as people run it, so it is compiled first.
beforeAll(() => void execFileSync("node", ["node_modules/typescript/bin/tsc", "-p", "tsconfig.build.json"]), 60_000);

function galley(...args: string[]): Promise<{ code: number; out: string; json: () => Record<string, unknown> }> {
  return new Promise((done) => {
    execFile("node", [COMMAND, ...args], { cwd: root, env: { ...env, HOME: root, XDG_CONFIG_HOME: join(root, ".config") } }, (error, out) =>
      done({ code: error ? 1 : 0, out, json: () => JSON.parse(out) as Record<string, unknown> }),
    );
  });
}

it("sets up a folder that both kinds of agent instructions find", async () => {
  await galley("init", ".");
  expect(await readFile(join(root, "AGENTS.md"), "utf8")).toContain("galley list");
  expect(await readFile(join(root, "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n");
});

it("never replaces instructions that are already there", async () => {
  await writeFile(join(root, "CLAUDE.md"), "mine");
  await galley("init", ".");
  expect(await readFile(join(root, "CLAUDE.md"), "utf8")).toBe("mine");
});

it("adds a pointer to instructions that are already there, once, and keeps every word", async () => {
  await writeFile(join(root, "AGENTS.md"), "# Mine\n\nBe kind.");
  await galley("init", ".");
  const first = await readFile(join(root, "AGENTS.md"), "utf8");
  expect(first.startsWith("# Mine\n\nBe kind.")).toBe(true);
  expect(first).toContain("galley guide");
  await galley("init", ".");
  expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(first);
});

it("does not write through a link to instructions kept somewhere else", async () => {
  await writeFile(join(root, "shared.md"), "shared");
  await symlink("shared.md", join(root, "AGENTS.md"));
  expect((await galley("init", ".")).out).toContain("galley guide");
  expect(await readFile(join(root, "shared.md"), "utf8")).toBe("shared");
});

it("gives Claude Code and Codex the same skills, and keeps ones you changed", async () => {
  await galley("init", ".");
  for (const name of ["galley-write", "galley-template", "galley-diagram", "galley-publish", "galley-organize", "galley-migrate"]) {
    const claude = await readFile(join(root, ".claude/skills", name, "SKILL.md"), "utf8");
    expect(claude).toMatch(new RegExp(`^---\\nname: ${name}\\ndescription: Use when .+\\n---\\n`));
    expect(await readFile(join(root, ".agents/skills", name, "SKILL.md"), "utf8")).toBe(claude);
  }
  const changed = join(root, ".claude/skills/galley-write/SKILL.md");
  await writeFile(changed, "mine");
  expect((await galley("init", ".")).out).toContain("galley-write");
  expect(await readFile(changed, "utf8")).toBe("mine");
});

it("installs the skills for every project in the home folder", async () => {
  await galley("skills");
  expect(await readFile(join(root, ".claude/skills/galley-write/SKILL.md"), "utf8")).toContain("galley guide");
  expect(await readFile(join(root, ".agents/skills/galley-write/SKILL.md"), "utf8")).toContain("galley guide");
});

it("moves a doc without losing its Confluence page", async () => {
  await writeFile(join(root, "a.md"), "# A\n");
  const links = join(root, ".config/galley/pages.json");
  const page = { pageId: "9", spaceId: "7", site: "acme.atlassian.net", url: "https://acme.atlassian.net/wiki/9", version: 1, hash: "" };
  await mkdir(dirname(links), { recursive: true });
  await writeFile(links, JSON.stringify({ [join(await realpath(root), "a.md")]: page }));
  expect((await galley("move", "a.md", "plans/b.md", "--json")).json()).toEqual({ from: "a.md", path: "plans/b.md" });
  expect((await galley("list", ".", "--json")).json()).toMatchObject({ docs: [{ path: "plans/b.md", url: page.url }] });
  expect((await galley("move", "plans/b.md", "../out.md", "--json")).code).toBe(1);
});

it("lets an agent create, check and list docs as JSON", async () => {
  expect((await galley("new", "plans/a.md", "--title", "Plan A", "--json")).json()).toMatchObject({ title: "Plan A" });
  expect((await galley("check", "plans/a.md", "--json")).json()).toMatchObject({ ok: true, files: [{ file: "plans/a.md", notes: [] }] });
  expect((await galley("list", ".", "--json")).json()).toMatchObject({ docs: [{ path: "plans/a.md", title: "Plan A", state: "not-published", url: null }] });
});

it("reports warnings as JSON and still exits with 1", async () => {
  await writeFile(join(root, "a.md"), "# A\n\n<marquee>\nx\n</marquee>\n");
  const { code, json } = await galley("check", "a.md", "--json");
  expect(code).toBe(1);
  expect(json()).toMatchObject({ ok: false, files: [{ notes: [{ level: "warning", line: 3 }] }] });
});

it.each([
  [["publish", "a.md"], "not-connected"],
  [["import", "123"], "not-connected"],
  [["check", "none.md"], "missing"],
  [["new", "a.md"], "exists"],
  [["import"], "usage"],
  [["publish", "a.md", "--overwrite"], "usage"],
  [["list", "--nope"], "usage"],
])("answers %j with the code %s", async (args, code) => {
  await writeFile(join(root, "a.md"), "# A\n");
  const result = await galley(...args, "--json");
  expect(result.code).toBe(1);
  expect(result.json()).toMatchObject({ error: { code } });
});

it("does not let text from a page control the terminal", () => {
  expect(printable("a\u001b]0;owned\u0007\u009b2Jb\u202ec\nd\te")).toBe("a]0;owned2Jbc\nd\te");
});

it("passes on why Confluence was left alone, with the page to look at", () => {
  const error = new PublishError("would-lose-content", "jira macro", "https://acme.atlassian.net/wiki/x", "9@4");
  expect(describeError(error)).toEqual({ code: "would-lose-content", message: "jira macro", url: "https://acme.atlassian.net/wiki/x", approval: "9@4" });
});
