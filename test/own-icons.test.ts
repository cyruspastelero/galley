import { execFile, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compiled } from "./build-once.js";
import { startServer } from "../src/server/server.js";
import { DocStore } from "../src/server/store.js";
import { iconGroups, iconItems } from "../src/sketch/catalogue.js";
import { drawDiagram } from "../src/sketch/engine.js";
import { checkIcon, withOwnIcons } from "../src/sketch/own-icons.js";
import { keyOf } from "./key-of.js";

const svg = (inside: string, attrs = 'viewBox="0 0 64 64"') => `<svg xmlns="http://www.w3.org/2000/svg" ${attrs} fill="none" stroke="#173651" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inside}</svg>`;
const good = svg('<path d="M10 10Q30 12 50 10"/><path d="M10 50L50 50"/>');
const problems = (source: string, name = "crate") => checkIcon({ name, source }).join("\n");

describe("an icon a reader made", () => {
  it("draws in a diagram by its name", async () => {
    const { icons } = withOwnIcons([{ name: "crate", source: good }]);
    const drawing = (await drawDiagram("flowchart LR\nA[sketch:crate Stock]", { icons })).svg;
    expect(drawing).toContain(icons["crate"]!.body);
    expect(drawing).not.toContain("sketch:");
  });

  it("is listed in a group of its own", () => {
    const { icons } = withOwnIcons([{ name: "crate", source: good }]);
    expect(iconGroups(iconItems(icons)).at(-1)).toMatchObject({ title: "Your icons", items: [{ name: "crate" }] });
  });

  it("cannot replace a built-in one", () => {
    const { icons, refused } = withOwnIcons([{ name: "lock", source: good }]);
    expect(refused["lock"]).toContain("built-in");
    expect(icons["lock"]!.use).not.toBe("Your own icon");
  });

  it.each([
    ["a script", svg("<script>alert(1)</script>")],
    ["a style", svg("<style>@import url(https://evil.example)</style>")],
    ["a link", svg('<a href="https://evil.example"><path d="M1 1L9 9"/></a>')],
    ["a picture", svg('<image href="https://evil.example/a.png"/>')],
    ["other HTML", svg("<foreignObject><p>x</p></foreignObject>")],
    ["an event", svg('<path d="M1 1L9 9" onclick="alert(1)"/>')],
    ["a colour that loads something", svg('<path d="M1 1L9 9" fill="url(https://evil.example#a)"/>')],
    ["a class", svg('<path d="M1 1L9 9" class="x"/>')],
    ["a reference", svg('<use href="#a"/>')],
    ["an entity", `<!DOCTYPE svg [<!ENTITY a "b">]>${good}`],
    ["text", svg("<text>hi</text>")],
    ["a number too big to count", svg('<path d="M1 1L1e308 1e308"/>')],
    ["a number that is not one", svg('<rect x="1e999" y="1" width="9" height="9"/>')],
    ["a line far outside its square", svg('<path d="M10 10L5000 10"/>')],
    ["a circle with a giant radius", svg('<circle cx="32" cy="32" r="1e200"/>')],
    ["a huge file", svg(`<path d="M1 1${"L9 9".repeat(9000)}"/>`)],
  ])("is refused when it holds %s", (_what, source) => {
    const { icons, refused } = withOwnIcons([{ name: "crate", source }]);
    expect(refused["crate"]).toBeTruthy();
    expect(icons["crate"]).toBeUndefined();
  });
});

it("one broken icon never stops the others", () => {
  const hostile = ["M1 1", "M0 0L0 0Z", "M1e9 1Q1 1 1 1", "M1 1A0 0 0 0 0 9 9", "M1 1A9 9 0 9 9 9 9", "Z", "L", ""].map((d, index) => ({ name: `bad-${index}`, source: svg(`<path d="${d}"/>`) }));
  const nested = { name: "nested", source: svg("<g>".repeat(3000) + "</g>".repeat(3000)) };
  const { icons } = withOwnIcons([...hostile, nested, { name: "crate", source: good }]);
  expect(icons["crate"]).toBeDefined();
  for (const { body } of Object.values(icons)) expect(body).not.toMatch(/NaN|Infinity/);
});

describe("checking an icon", () => {
  it("passes the example that comes with the skill", async () => {
    expect(problems(await readFile("skills/galley-diagram/example-icon.svg", "utf8"), "warehouse")).toBe("");
  });

  it.each([
    ["the wrong size", svg('<path d="M10 10L20 20"/>', 'viewBox="0 0 24 24"'), "viewBox"],
    ["another colour", good.replace("#173651", "#ff0000"), "#ff0000"],
    ["a thick line", good.replace('width="2"', 'width="6"'), "stroke-width"],
    ["square ends", good.replace('linecap="round"', 'linecap="butt"'), "round"],
    ["a line on the edge", svg('<path d="M0 10L64 10"/>'), "edge"],
    ["too many strokes", svg('<path d="M10 10L20 20"/>'.repeat(30)), "30 strokes"],
  ])("says what to change about %s", (_what, source, word) => {
    expect(problems(source)).toContain(word);
  });
});

describe("in a docs folder", () => {
  const COMMAND = compiled("cli/main.js");
  let base: string;
  let root: string;
  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "galley-icons-"));
    root = join(base, "docs");
    await mkdir(join(root, "assets/icons"), { recursive: true });
    await writeFile(join(root, "assets/icons/crate.svg"), good);
    await writeFile(join(root, "plan.md"), "# Plan\n\n```mermaid\nflowchart LR\naccTitle: Stock\nA[sketch:crate Stock] --> B\n```\n");
  });
  afterEach(() => rm(base, { recursive: true }));
  const galley = (...args: string[]) =>
    new Promise<{ code: number; out: string }>((done) => execFile("node", [COMMAND, ...args], { cwd: root }, (error, out) => done({ code: error ? 1 : 0, out })));

  it("check, draw and the list of icons all know it", async () => {
    expect((await galley("check", "plan.md")).out).not.toContain("Diagram");
    expect((await galley("draw", "plan.md")).out).not.toContain("warning");
    expect(await readFile(join(root, "plan.svg"), "utf8")).not.toContain("sketch:crate");
    expect((await galley("draw", "--icons")).out).toMatch(/^crate +Your own icon/m);
  });

  it("says ready for a good icon, and what to fix in another", async () => {
    expect(await galley("check", "assets/icons/crate.svg")).toEqual({ code: 0, out: "assets/icons/crate.svg: ready.\n" });
    await writeFile(join(root, "assets/icons/bad.svg"), good.replace("#173651", "red"));
    const bad = await galley("check", "assets/icons/bad.svg");
    expect(bad.code).toBe(1);
    expect(bad.out).toContain("Replace red");
    await writeFile(join(root, "crate.svg"), good);
    expect((await galley("check", "crate.svg")).out).toContain("assets/icons/");
  });

  it("says why an icon it uses was refused", async () => {
    await writeFile(join(root, "assets/icons/crate.svg"), svg("<script/>"));
    expect((await galley("check", "plan.md")).out).toContain("<script> is not allowed");
  });

  it("never reads an icon through a link that leaves the folder", async () => {
    await writeFile(join(base, "secret.svg"), good);
    await symlink(join(base, "secret.svg"), join(root, "assets/icons/secret.svg"));
    expect((await (await DocStore.open(root)).iconFiles()).map(({ name }) => name)).toEqual(["crate"]);
  });

  it("finds an icon beside a doc from the folder above, and the nearest one wins", async () => {
    await mkdir(join(root, "team/plans"), { recursive: true });
    await mkdir(join(root, "team/assets/icons"), { recursive: true });
    await writeFile(join(root, "team/assets/icons/truck.svg"), good);
    await writeFile(join(root, "team/assets/icons/crate.svg"), svg('<path d="M20 20L30 30"/>'));
    await writeFile(join(root, "team/plans/a.md"), "```mermaid\nflowchart LR\naccTitle: Stock\nA[sketch:truck Stock] --> B\n```\n");
    expect((await galley("check", "team/plans/a.md")).out).not.toContain("no icon");
    const files = await (await DocStore.open(root)).iconFiles("team/plans/a.md");
    expect(files.map(({ name }) => name)).toEqual(["crate", "truck"]);
    expect(files[0]!.source).toContain("M20 20L30 30");
    expect((await (await DocStore.open(root)).iconFiles("other/b.md")).map(({ name }) => name)).toEqual(["crate"]);
  });

  it("reads no more of a file than an icon may hold, and skips what is not a plain file", async () => {
    await writeFile(join(root, "assets/icons/huge.svg"), "x".repeat(5_000_000));
    await mkdir(join(root, "assets/icons/folder.svg"));
    execFileSync("mkfifo", [join(root, "assets/icons/pipe.svg")]);
    await writeFile(join(root, "assets/icons/locked.svg"), good, { mode: 0o000 });
    const files = await (await DocStore.open(root)).iconFiles();
    expect(files.map(({ name }) => name)).toEqual(["crate", "huge"]);
    expect(files[1]!.source.length).toBeLessThan(40_000);
    expect(withOwnIcons(files).refused["huge"]).toContain("larger than");
  });

  it("the app gets the files, but only with its key", async () => {
    const server = await startServer(root, 0);
    try {
      expect((await fetch(`${server.url}/api/icons`)).status).toBe(401);
      const answer = await fetch(`${server.url}/api/icons`, { headers: { "x-galley": keyOf(server) } });
      expect(await answer.json()).toEqual({ icons: [{ name: "crate", source: good }] });
    } finally {
      await server.close();
    }
  });
});
