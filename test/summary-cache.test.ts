import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { parseDoc } from "../src/core/parse.js";
import { DocStore } from "../src/server/store.js";

vi.mock("../src/core/parse.js", { spy: true });

it("the library of a large folder is not worked out again when nothing changed", async () => {
  const root = await mkdtemp(join(tmpdir(), "galley-"));
  try {
    for (const name of ["a", "b", "c"]) await writeFile(join(root, `${name}.md`), `---\nstatus: draft\n---\n# Title ${name}\n`);
    await writeFile(join(root, "none.md"), "no title\n");
    const store = await DocStore.open(root);
    const first = await store.list();
    vi.mocked(parseDoc).mockClear();
    expect(await store.list()).toEqual(first);
    expect(parseDoc).not.toHaveBeenCalled();
    await writeFile(join(root, "b.md"), "# Renamed\n");
    await writeFile(join(root, "other.md"), "no title\n");
    expect((await store.list()).map(({ title, status }) => [title, status])).toEqual([["Title a", "draft"], ["Renamed", null], ["Title c", "draft"], ["none", null], ["other", null]]);
    expect(parseDoc).toHaveBeenCalledTimes(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
