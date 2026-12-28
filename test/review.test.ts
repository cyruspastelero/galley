import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildCopy, buildDoc } from "../src/core/document.js";
import { startServer } from "../src/server/server.js";
import { signIn } from "./sign-in.js";
import { DocStore } from "../src/server/store.js";

const htmlOf = (markdown: string): string => buildDoc("a.md", markdown, "").blocks.map((block) => block.html).join("");
const warnings = (markdown: string): string[] =>
  buildDoc("a.md", markdown, "").notes.filter((note) => note.level === "warning").map((note) => note.message);

describe("content is never lost silently", () => {
  it("keeps text between two horizontal rules at the top of a doc", () => {
    const markdown = "---\n\n## Section A\n\nowner: important text\n\n---\n\nmore\n";
    expect(htmlOf(markdown)).toContain("important text");
    expect(buildCopy("a.md", markdown, "confluence").html).toContain("important text");
    expect(buildCopy("a.md", markdown, "markdown").text).toContain("important text");
  });

  it.each(["---\n\nowner: internal\n---\nBody", "---\n# comment\nowner: internal\n---\nBody", '---\n"owner": internal\n---\nBody'])(
    "keeps metadata out of the page: %j",
    (markdown) => expect(buildCopy("a.md", markdown, "confluence").html).not.toContain("internal"),
  );

  it("keeps prose between rules even when its first line looks like a key", () => {
    expect(htmlOf("---\nNote: read first\n\n## Rollout steps\n\n---\nbody")).toContain("Rollout steps");
  });

  it("does not leak its own stand-ins into an unclosed fence", () => {
    const html = htmlOf("<details><summary>S</summary>\n```\ncode\n</details>\n\n[r]: https://x.io\n[^1]: n");
    expect(html).toContain("code");
    expect(html).not.toMatch(/galley-stand|&lt;x&gt;|\[r\]/);
  });

  it("does not mistake mentions of a tag in code for nesting", () => {
    expect(warnings("`<details>` ".repeat(80))).toEqual([]);
  });

  it("reads frontmatter after a byte order mark and leaves it out of every copy", () => {
    const markdown = "\uFEFF---\ntitle: Real title\n---\n\nBody";
    expect(buildDoc("a.md", markdown, "").title).toBe("Real title");
    expect(buildCopy("a.md", markdown, "markdown").text).toBe("Body");
  });

  it("keeps line numbers right below frontmatter", () => {
    expect(buildDoc("a.md", "---\ntitle: T\n---\n\nBody", "").blocks[0]?.line).toBe(5);
  });

  it("warns when a row has more cells than its table", () => {
    expect(warnings("| a | b |\n|---|---|\n| `x|y` | keep-me |").join()).toContain("more cells");
  });

  it("includes a footnote that only another footnote mentions", () => {
    expect(htmlOf("A[^1]\n\n[^1]: see[^2]\n[^2]: SECOND")).toContain("SECOND");
  });

  it("resolves links and footnotes defined outside a compact details block", () => {
    const html = htmlOf("<details><summary>S</summary>\n[doc][r] and n[^1]\n</details>\n\n[r]: https://example.com\n[^1]: NOTE");
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain("<sup>[1]</sup>");
    expect(html.match(/NOTE/g)).toHaveLength(1);
  });

  it("keeps the order of blocks inside a task", () => {
    const { html } = buildCopy("a.md", "- [ ] one\n\n  ```\n  two\n  ```\n\n  three", "confluence");
    expect(html.indexOf("one")).toBeLessThan(html.indexOf("two"));
    expect(html.indexOf("two")).toBeLessThan(html.indexOf("three"));
  });
});

describe("files on disk", () => {
  let base: string;
  let root: string;
  let store: DocStore;
  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "galley-review-"));
    root = join(base, "docs");
    await mkdir(root);
    await writeFile(join(root, "good.md"), "# Good");
    store = await DocStore.open(root);
  });
  afterEach(() => rm(base, { recursive: true }));

  it.each([
    ["quotes", "> ".repeat(10_000) + "x"],
    ["lists", "- ".repeat(8_000) + "x"],
    ["quotes in a footnote", "[^1]: " + "> ".repeat(10_000) + "x"],
    ["details", "<details>".repeat(3_000) + "x" + "</details>".repeat(3_000)],
  ])("shows a doc with absurdly nested %s as plain text and keeps the library working", async (_kind, markdown) => {
    await writeFile(join(root, "deep.md"), markdown);
    expect((await store.list()).map((doc) => doc.path)).toEqual(["deep.md", "good.md"]);
    expect((await store.search("good")).map((result) => result.path)).toEqual(["good.md"]);
    expect((await store.read("deep.md")).notes[0]?.message).toContain("nested too deeply");
  });

  it("refuses to open a file that is not UTF-8 rather than damage it, and still lists it", async () => {
    const bytes = Buffer.from([0x63, 0x61, 0x66, 0xe9]);
    await writeFile(join(root, "old.md"), bytes);
    await expect(store.read("old.md")).rejects.toMatchObject({ code: "unreadable" });
    expect(await readFile(join(root, "old.md"))).toEqual(bytes);
    expect((await store.list()).map((doc) => doc.title)).toEqual(["Good", "old"]);
    expect(await store.trash("old.md")).toContain("old.md");

  });

  it("renames when only the letter case changes", async () => {
    expect((await store.rename("good.md", "Good.md")).path).toBe("Good.md");
    expect((await store.list()).map((doc) => doc.path)).toEqual(["Good.md"]);
  });

  it.skipIf(process.platform === "win32")("lists and opens a file with a backslash in its name", async () => {
    await writeFile(join(root, "a\\b.md"), "# Slash");
    expect((await store.list()).map((doc) => doc.title)).toContain("Slash");
  });

  it("does not follow a link that is swapped to point outside", async () => {
    await writeFile(join(base, "secret.md"), "SECRET");
    const { rename } = await import("node:fs/promises");
    let isRunning = true;
    const swapping = (async () => {
      for (let turn = 0; isRunning; turn += 1) {
        const temporary = join(root, ".swap");
        await symlink(turn % 2 ? join(base, "secret.md") : join(root, "good.md"), temporary);
        await rename(temporary, join(root, "link.md"));
      }
    })();
    const seen = new Set<string>();
    for (let turn = 0; turn < 400; turn += 1) seen.add(await store.read("link.md").then((doc) => doc.markdown, () => ""));
    isRunning = false;
    await swapping;
    expect(seen).not.toContain("SECRET");
  }, 20_000);
});

it("survives a request address that is not valid", async () => {
  const root = await mkdtemp(join(tmpdir(), "galley-review-"));
  const server = await startServer(root, 0);
  const answer = await new Promise<string>((resolve, reject) => {
    const socket = connect(Number(new URL(server.url).port), "127.0.0.1", () => socket.write("GET // HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"));
    socket.once("data", (data) => resolve(data.toString()));
    socket.once("error", reject);
  });
  expect(answer).toContain("HTTP/1.1 400");
  expect((await fetch(`${server.url}/api/state`, { headers: { cookie: await signIn(server) } })).status).toBe(200);
  await server.close();
  await rm(root, { recursive: true });
});
