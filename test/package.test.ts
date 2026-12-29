import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { compiled } from "./build-once.js";

const manifest = readFileSync("package.json", "utf8");
const pkg = JSON.parse(manifest);
const require = createRequire(import.meta.url);

it("the installed command and the README download use the package version", () => {
  const version = execFileSync(process.execPath, [compiled("cli/main.js"), "--version"], { encoding: "utf8" }).trim();
  expect(version).toBe(pkg.version);
  const download = "/releases/download/v" + pkg.version + "/" + pkg.name + "-" + pkg.version + ".tgz";
  expect(readFileSync("README.md", "utf8")).toContain(download);
});

it("states each project link once and supports the Node versions required by the HTML converter", () => {
  for (const field of ["repository", "bugs", "homepage"]) expect(manifest.match(new RegExp(`"${field}"\\s*:`, "g"))).toHaveLength(1);
  expect(pkg.engines.node).toBe(require("jsdom/package.json").engines.node);
});

it("ships the document schema without installing Atlaskit's editor dependencies in the reader's project", () => {
  expect(pkg.dependencies["@atlaskit/adf-schema"]).toBeUndefined();
  expect(pkg.devDependencies["@atlaskit/adf-schema"]).toBeDefined();
  expect(pkg.dependencies["prosemirror-model"]).toBeDefined();
});

it("converts formatted HTML with the test build while keeping the packaged CLI separate", async () => {
  expect(compiled("cli/main.js")).not.toBe(resolve(pkg.bin.galley));
  const { htmlToAdf } = (await import(compiled("confluence/adf.js"))) as typeof import("../src/confluence/adf.js");
  const body = htmlToAdf("<h2>Heading</h2><p>Text</p><ul><li>One</li></ul>");
  expect(body.content.map(({ type }) => type)).toEqual(["heading", "paragraph", "bulletList"]);
});
