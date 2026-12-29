import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { installSkills } from "../src/cli/instructions.js";

let base: string;
let from: string;
let folder: string;
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "galley-skills-"));
  from = join(base, "skills");
  folder = join(base, "docs");
  await mkdir(join(from, "galley-draw/more"), { recursive: true });
  await mkdir(folder);
  await writeFile(join(from, "galley-draw/SKILL.md"), "# Draw");
  await writeFile(join(from, "galley-draw/icon.svg"), "<svg/>");
  await writeFile(join(from, "galley-draw/more/deep.md"), "deep");
});
afterEach(() => rm(base, { recursive: true }));

const copy = (name: string) => join(folder, ".claude/skills/galley-draw", name);

it("copies every file of a skill, not only its instructions", async () => {
  await installSkills(folder, { followLinks: false, from });
  expect(await readFile(copy("icon.svg"), "utf8")).toBe("<svg/>");
  expect(await readFile(join(folder, ".agents/skills/galley-draw/more/deep.md"), "utf8")).toBe("deep");
});

it("keeps a file the reader changed, says so, and still adds the new ones", async () => {
  await mkdir(copy(""), { recursive: true });
  await writeFile(copy("icon.svg"), "mine");
  const lines = await installSkills(folder, { followLinks: false, from });
  expect(await readFile(copy("icon.svg"), "utf8")).toBe("mine");
  expect(await readFile(copy("more/deep.md"), "utf8")).toBe("deep");
  expect(lines.join("\n")).toContain("icon.svg is different");
});

it("never writes through a link inside a skill's folder that leads somewhere else", async () => {
  const outside = join(base, "outside");
  await mkdir(outside);
  await mkdir(copy(""), { recursive: true });
  await symlink(outside, copy("more"));
  const lines = await installSkills(folder, { followLinks: false, from });
  expect(await readdir(outside)).toEqual([]);
  expect(lines.join("\n")).toContain("leads outside");
});
