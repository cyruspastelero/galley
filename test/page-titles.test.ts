import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { installSkills, writeInstructions } from "../src/cli/instructions.js";
import { planDoc } from "../src/cli/where.js";
import { guide } from "../src/core/guide.js";

let root: string;
beforeEach(async () => void (root = await mkdtemp(join(tmpdir(), "galley-titles-"))));
afterEach(() => rm(root, { recursive: true }));

function namingRules(text: string) {
  expect(text).toContain("Parent: Child");
  expect(text).toContain("sentence case");
  expect(text).toContain("acronyms");
  expect(text).toContain("# Payments: Refund policy");
  expect(text).toContain("payments/refund-policy.md");
  expect(text).toContain("Payments: Refund API");
  expect(text).toContain("Draft");
  expect(text).toContain("v2");
  expect(text).toMatch(/reader.s exact title/);
  expect(text).toMatch(/existing titles and paths/);
}

it("the guide, a fresh folder and both installed writing skills teach the same parent and subpage titles", async () => {
  await writeInstructions(root);
  await installSkills(root, { followLinks: false });
  expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(guide);
  namingRules(guide);
  for (const target of [".agents", ".claude"]) {
    namingRules(await readFile(join(root, target, "skills/galley-write/SKILL.md"), "utf8"));
  }
});

it("existing agent instructions keep their own text and get the same naming advice once", async () => {
  const file = join(root, "AGENTS.md");
  const existing = "# Project rules\n\nKeep titles from the reader.";
  await writeFile(file, existing);
  await writeInstructions(root);
  const first = await readFile(file, "utf8");
  expect(first.startsWith(existing)).toBe(true);
  namingRules(first);
  await writeInstructions(root);
  expect(await readFile(file, "utf8")).toBe(first);
});

it("the two example titles resolve to separate files under the existing Payments page", async () => {
  await writeFile(join(root, "payments.md"), "# Payments\n");
  expect(await planDoc("Payments: Refund policy", root, false)).toMatchObject({
    action: "create", parent: "payments.md", path: "payments/refund-policy.md",
  });
  expect(await planDoc("Payments: Refund API", root, false)).toMatchObject({
    action: "create", parent: "payments.md", path: "payments/refund-api.md",
  });
});
