import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "galley-package-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function makeFile(path: string, content = "sample") {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

it("excludes private workspace data even on a machine without a global Git ignore", () => {
  makeFile(".gitignore", readFileSync(".gitignore", "utf8"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  const files = [".env", ".env.local", "test/.npmrc", "personal_docs/notes.md", "workspace/.galley/trash/draft.md", "test/private.pem", "test/client.p12"];
  const output = execFileSync("git", ["-c", "core.excludesFile=/dev/null", "check-ignore", "--stdin"], {
    cwd: root, input: files.join("\n") + "\n", encoding: "utf8",
  });
  expect(output.trim().split("\n")).toEqual(files);
});

it("packs only public runtime and skill assets even with stray files in output directories", () => {
  makeFile("package.json", readFileSync("package.json", "utf8"));
  const included = [
    "dist/cli/main.js", "dist/core/dialects/example.js", "dist/server/server.js", "dist/web/assets/site.js",
    "dist/sketch/index.js", "dist/schema/index.cjs", "dist/web/index.html", "dist/web/assets/geist.woff2",
    "dist/web/licenses.md", "dist/schema/licenses.md", "dist/sketch/licenses.md", "licenses/Kalam-OFL.txt",
    "skills/galley-diagram/SKILL.md", "skills/galley-diagram/example-icon.svg", "skills/galley-diagram/assets.md",
  ];
  for (const path of [...included, "dist/cli/output.log", "dist/debug.js", "dist/web/assets/dev.map", "dist/work/.env",
    "dist/web/old-doc.md", "licenses/debug.log", "skills/galley-write/private.md", "skills/private/SKILL.md"]) makeFile(path);
  const json = execFileSync("npm", ["pack", "--ignore-scripts", "--dry-run", "--json"], {
    cwd: root, encoding: "utf8", env: { ...process.env, npm_config_offline: "true" },
  });
  const [result] = JSON.parse(json);
  expect(result.files.map((file: { path: string }) => file.path).sort()).toEqual([...included, "package.json"].sort());
});
