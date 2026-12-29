import { execFile, execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { diagramsIn } from "../src/core/diagrams.js";
import { examples } from "../src/sketch/examples.js";

const COMMAND = resolve("dist/cli/main.js");
let root: string;
beforeEach(async () => void (root = await mkdtemp(join(tmpdir(), "galley-draw-"))));
afterEach(() => rm(root, { recursive: true }));
beforeAll(() => void execFileSync("node", ["node_modules/typescript/bin/tsc", "-p", "tsconfig.build.json"]), 60_000);

function galley(...args: string[]): Promise<{ code: number; out: string; problem: string }> {
  return new Promise((done) => {
    execFile("node", [COMMAND, ...args], { cwd: root }, (error, out, problem) => done({ code: error ? 1 : 0, out, problem }));
  });
}
const write = (name: string, text: string) => writeFile(join(root, name), text);
const read = (name: string) => readFile(join(root, name), "utf8");

it("draws a diagram file beside it, on white, with its lettering inside", async () => {
  await write("flow.mmd", "flowchart LR\n  A[Ask] --> B[Answer]\n");
  const { code, out } = await galley("draw", "flow.mmd");
  expect(code).toBe(0);
  expect(out).toContain("flow.svg");
  const svg = await read("flow.svg");
  expect(svg).toContain("@font-face");
  expect(svg).toMatch(/<rect [^>]*fill="#ffffff"/);
});

it("draws every diagram in a doc, even inside a list", async () => {
  await write("plan.md", "---\ntitle: Plan\n---\n# Plan\n\n```mermaid\nflowchart LR\nA --> B\n```\n\n- Then:\n\n  ```mermaid\n  flowchart LR\n  C --> D\n  ```\n");
  const { out } = await galley("draw", "plan.md", "--json");
  expect(JSON.parse(out)).toMatchObject({ ok: true, diagrams: [{ line: 7, kind: "flowchart-v2" }, { line: 14, kind: "flowchart-v2" }] });
  expect(await read("plan-1.svg")).toContain(">A<");
  expect(await read("plan-2.svg")).toContain(">D<");
});

it("draws the same picture as the app", async () => {
  await write("a.mmd", examples[0]!.code);
  await galley("draw", "a.mmd", "--out", "one.svg");
  await galley("draw", "a.mmd", "--out", "two.svg");
  expect(await read("one.svg")).toBe(await read("two.svg"));
});

it("names the line of the file, shows it and says how to fix it", async () => {
  await write("plan.md", "# Plan\n\n```mermaid\nflowchart LR\n  A[Pay (now)] --> B\n```\n");
  const { code, out } = await galley("draw", "plan.md");
  expect(code).toBe(1);
  expect(out).toContain("plan.md:5 error:");
  expect(out).toContain("A[Pay (now)] --> B");
  expect(out).toContain('Write: A["Pay (now)"] --> B');
});

it("checking a doc finds the same mistakes and gives the same advice", async () => {
  await write("bad.md", "```mermaid\nflowchart LR\nA -> B\n```\n");
  const bad = await galley("check", "bad.md");
  expect(bad.code).toBe(1);
  expect(bad.out).toContain("bad.md:3 warning:");
  expect(bad.out).toContain("Write: A --> B");
  await write("busy.md", "```mermaid\nflowchart LR\nA{Paid?} --> B\nA --> C\n```\n");
  const busy = await galley("check", "busy.md");
  expect(busy.code).toBe(0);
  expect(busy.out).toContain("busy.md:3 info:");
});

it("never replaces a picture it did not draw, and does redraw its own", async () => {
  await write("flow.mmd", "flowchart LR\nA --> B");
  await write("flow.svg", "<svg>mine</svg>");
  const refused = await galley("draw", "flow.mmd");
  expect(refused.code).toBe(1);
  expect(refused.problem).toContain("--out");
  expect(await read("flow.svg")).toBe("<svg>mine</svg>");
  await galley("draw", "flow.mmd", "--out", "own.svg");
  await write("flow.mmd", "flowchart LR\nA --> Changed");
  expect((await galley("draw", "flow.mmd", "--out", "own.svg")).code).toBe(0);
  expect(await read("own.svg")).toContain("Changed");
});

it("does not write through a link", async () => {
  await write("flow.mmd", "flowchart LR\nA --> B");
  await galley("draw", "flow.mmd", "--out", "real.svg");
  const before = await read("real.svg");
  await symlink("real.svg", join(root, "link.svg"));
  await write("flow.mmd", "flowchart LR\nA --> C");
  expect((await galley("draw", "flow.mmd", "--out", "link.svg")).code).toBe(1);
  expect(await read("real.svg")).toBe(before);
});

it("says where to get a PNG instead of writing one that is not", async () => {
  await write("flow.mmd", "flowchart LR\nA --> B");
  expect((await galley("draw", "flow.mmd", "--out", "flow.png")).problem).toContain(".svg");
});

it("lists the examples, and prints one that draws as it is", async () => {
  const { out } = await galley("draw", "--example");
  for (const { kind, use } of examples) expect(out).toMatch(new RegExp(`${kind} +${use.slice(0, 12)}`));
  await write("a.mmd", (await galley("draw", "--example", "user-flow")).out);
  expect(await galley("draw", "a.mmd")).toMatchObject({ code: 0, out: expect.not.stringContaining("warning") });
  expect((await galley("draw", "--example", "poem")).problem).toContain("decision-tree");
});

it("lists the icons with what they are for", async () => {
  const { out } = await galley("draw", "--icons");
  expect(out).toMatch(/^robot +A bot/m);
  expect(out).toMatch(/^phone-screen .*\nbrowser-screen /);
});

it("stays quiet when only the first lines of a list are read", () => {
  const { stderr } = spawnSync("sh", ["-c", `node "${COMMAND}" draw --icons | head -1`], { encoding: "utf8" });
  expect(stderr).toBe("");
});

it("says where the picture goes", async () => {
  expect((await galley("draw", "--help")).out).toContain("beside the file");
});

it("says when a doc has no diagram", async () => {
  await write("plan.md", "# Plan");
  expect((await galley("draw", "plan.md")).problem).toContain("no diagram");
});

it("finds the diagrams the page shows, with the line each starts on", () => {
  expect(diagramsIn("a\n\n```mermaid\nx\n```\n\n> ```Mermaid\n> y\n> ```\n\n```js\nz\n```")).toEqual([{ code: "x", line: 4 }, { code: "y", line: 8 }]);
});
