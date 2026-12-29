import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildCopy, buildDoc } from "../src/core/document.js";
import { fillTemplate, templates } from "../src/core/templates.js";
import { createFromTemplate } from "../src/server/new-doc.js";
import { DocStore } from "../src/server/store.js";

const TODAY = "2026-01-31";
const pagesOf = (id: string, path = "payments.md") => fillTemplate(id, path, "Payments", TODAY) ?? [];
const sets = templates.filter(({ pages }) => pages > 1).map(({ id }) => id);

describe("templates", () => {
  it.each(templates.map(({ id }) => id))("%s only warns about instructions that are not filled in yet", (id) => {
    for (const { path, markdown } of pagesOf(id)) {
      const doc = buildDoc(path, markdown, "");
      expect(doc.notes.filter(({ level }) => level === "warning").every(({ message }) => message.startsWith("Instructions from the template"))).toBe(true);
      const filled = buildDoc(path, markdown.replace(/_Write: [^_]*_/g, "Something"), "");
      expect(filled.notes.filter(({ level }) => level === "warning")).toEqual([]);
    }
  });

  it("has no table without a header", () => {
    for (const { id } of templates) for (const { markdown } of pagesOf(id)) expect(markdown).not.toMatch(/^\|[\s|]*\|\n\|[-|:\s]+\|$/m);
  });

  it("names the lines where an instruction is left, in a check and in a copy", () => {
    const markdown = "# A\n\n_Write: who this is for._\n\nText.\n\n- [ ] _Write: a task._\n";
    for (const { notes } of [buildDoc("a.md", markdown, ""), buildCopy("a.md", markdown, "confluence")]) {
      expect(notes.filter(({ level }) => level === "warning")).toEqual([{ level: "warning", line: 3, message: expect.stringMatching(/lines 3 and 7/) }]);
    }
  });

  it("says nothing about a code block that shows such an instruction", () => {
    expect(buildDoc("a.md", "# A\n\n```md\n_Write: who this is for._\n```\n", "").notes).toEqual([]);
  });

  it("comes with sets of a page and the pages under it", () => {
    expect(sets).toEqual(expect.arrayContaining(["project", "system"]));
    for (const id of sets) {
      const [top, ...under] = pagesOf(id);
      expect(top!.path).toBe("payments.md");
      expect(top!.markdown).toContain("{children}");
      expect(under.every(({ path }) => path.startsWith("payments/"))).toBe(true);
      // Two pages in a space cannot have the same title, so every one carries the name of the set.
      const names = [top!, ...under].map(({ markdown }) => /^# (.*)$/m.exec(markdown)![1]!);
      expect(new Set(names).size).toBe(names.length);
      expect(names.every((name) => name.startsWith("Payments"))).toBe(true);
    }
  });

  it("puts the pages of a set beside an index.md", () => {
    expect(pagesOf("system", "payments/index.md").every(({ path }) => /^payments\/[^/]+\.md$/.test(path))).toBe(true);
  });
});

describe("making docs from a set", () => {
  let root: string;
  beforeEach(async () => void (root = await mkdtemp(join(tmpdir(), "galley-templates-"))));
  afterEach(() => rm(root, { recursive: true, force: true }));

  it("makes the page and everything under it", async () => {
    const made = await createFromTemplate(await DocStore.open(root), "payments.md", "Payments", "system");
    expect(made!.doc.title).toBe("Payments");
    expect(made!.under.length).toBeGreaterThan(1);
    for (const path of made!.under) expect(await readFile(join(root, path), "utf8")).toMatch(/^# Payments: /);
  });

  it("makes nothing when one of the names is taken", async () => {
    const store = await DocStore.open(root);
    const last = pagesOf("system").at(-1)!.path;
    await store.create(last, "# Mine\n");
    await expect(createFromTemplate(store, "payments.md", "Payments", "system")).rejects.toThrow(last);
    expect((await store.list()).map(({ path }) => path)).toEqual([last]);
    expect(await readFile(join(root, last), "utf8")).toBe("# Mine\n");
  });

  it("knows no other template", async () => {
    await writeFile(join(root, "a.md"), "");
    expect(await createFromTemplate(await DocStore.open(root), "b.md", "B", "nope")).toBeNull();
  });
});
