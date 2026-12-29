import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PICTURES, pages } from "../scripts/diagram-pages.js";
import { catalogue } from "../src/sketch/catalogue.js";

it("the asset list, its page and every picture match what Galley draws now (if not, run `pnpm assets`)", async () => {
  const made = await pages();
  const stale = [...made].filter(([path, text]) => readFileSync(path, "utf8") !== text).map(([path]) => path);
  expect(stale).toEqual([]);
  expect(readdirSync(PICTURES).sort()).toEqual([...made.keys()].filter((path) => path.startsWith(PICTURES)).map((path) => path.slice(PICTURES.length + 1)).sort());
});

it("both lists name every shape, line, group, screen and icon", () => {
  const [forAgents, forReaders] = ["skills/galley-diagram/assets.md", "docs/diagrams.md"].map((path) => readFileSync(path, "utf8"));
  for (const { name, use } of catalogue().flatMap(({ items }) => items)) {
    expect(forAgents).toContain(name);
    expect(forAgents).toContain(use);
    expect(forReaders).toContain(`![${name}]`);
  }
});
