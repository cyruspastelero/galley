import { mkdtemp, readdir, readFile, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { htmlToAdf } from "../src/confluence/adf.js";
import { hashText } from "../src/core/parse.js";
import { type Kit, openKit } from "./mirror-kit.js";

const PAGE = "confluence/overview/old-notes.md";
let kit: Kit;
/** The folder with a copy of the space, which is not the one Galley has open. */
let other: string;
let open: string;
const publish = async (path: string) => kit.ask("POST", "/api/confluence/publish", { path, baseHash: hashText(await readFile(join(other, PAGE), "utf8")) });
beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);
beforeEach(async () => {
  kit = await openKit();
  await kit.start();
  other = kit.root;
  open = await realpath(await mkdtemp(join(tmpdir(), "galley-open-")));
});
afterEach(async () => {
  await kit.close();
  await rm(open, { recursive: true, force: true });
});

const filesIn = async (folder: string): Promise<string[]> => (await readdir(folder, { recursive: true })).sort();
/** Everything a request could change: files, page links, the mirror's settings and Confluence. */
const everything = async (): Promise<string> =>
  JSON.stringify([await filesIn(other), await readFile(join(other, PAGE), "utf8"), await readFile(kit.linksFile, "utf8"), JSON.parse(await readFile(kit.settingsFile, "utf8")), kit.writes()]);

type Paths = [name: string, make: (name: string) => string][];
const BAD: Paths = [
  ['".."', (name) => `../${name}/${PAGE}`],
  ['".." in the middle', (name) => `a/../../${name}/${PAGE}`],
  ['an encoded ".."', (name) => `%2e%2e/${name}/${PAGE}`],
  ["an encoded slash", (name) => `..%2f${name}%2f${PAGE}`],
  ["an absolute path", () => join(other, PAGE)],
  ["a hidden folder", () => `.hidden/${PAGE}`],
  ["a NUL", () => `${PAGE}\0.md`],
  ["an empty part", () => `confluence//overview/old-notes.md`],
  ["a link that leads out", () => `out/${PAGE}`],
  ["a file that is a link out", () => "out.md"],
];
const ROUTES: [name: string, send: (path: string) => Promise<{ status: number }>][] = [
  ["publish", publish],
  ["page", (path) => kit.ask("GET", `/api/confluence/page?path=${encodeURIComponent(path)}`)],
  ["trash", (path) => kit.ask("POST", "/api/trash", { path })],
  ["rename from", (from) => kit.ask("POST", "/api/rename", { from, to: "new.md" })],
  ["rename to", (to) => kit.ask("POST", "/api/rename", { from: "mine.md", to })],
  ["add", (path) => kit.ask("POST", "/api/mirror/add", { path, under: null })],
  ["add under", (under) => kit.ask("POST", "/api/mirror/add", { path: "mine.md", under })],
  ["copy", (path) => kit.ask("POST", "/api/mirror/copy", { path })],
  ["resolve", (path) => kit.ask("POST", "/api/mirror/resolve", { path })],
];

const expectRefused = async (send: (path: string) => Promise<{ status: number }>, path: string): Promise<void> => {
  const before = await everything();
  const { status } = await send(path);
  expect(status).toBeGreaterThanOrEqual(400);
  expect(status).toBeLessThan(500);
  expect(await everything()).toBe(before);
};

describe.each(ROUTES)("%s", (route, send) => {
  // "Rename to" may make a new file with a name that only looks encoded. It stays in the open folder.
  const paths = route === "rename to" ? BAD.filter(([name]) => !name.startsWith("an encoded")) : BAD;

  it.each(paths)("does not reach another folder's copy with %s", async (_, make) => {
    await kit.reopen(open);
    await symlink(other, join(open, "out"));
    await symlink(join(other, PAGE), join(open, "out.md"));
    await kit.ask("POST", "/api/doc", { path: "mine.md", markdown: "# Mine\n" });
    await expectRefused(send, make(other.split("/").at(-1)!));
  });

  it.each(paths)("does not leave the folder of its own copy with %s", async (_, make) => {
    await symlink(open, join(other, "out"));
    await symlink(join(open, "nothing.md"), join(other, "out.md"));
    // The app records this seed in history before the filesystem snapshot, instead of the watcher racing the request.
    const created = await kit.ask("POST", "/api/doc", { path: "mine.md", markdown: "# Mine\n" });
    expect(created.status).toBeLessThan(300);
    const before = await filesIn(open);
    // An absolute path or ".." that comes back to the same doc is refused too.
    await expectRefused(send, make(other.split("/").at(-1)!));
    expect(await filesIn(open)).toEqual(before);
  });
});

describe("a link inside the docs folder that leads into the copy", () => {
  beforeEach(() => symlink(join(other, "confluence"), join(other, "alias")));

  it("cannot be used to move a page out", async () => {
    const { status } = await kit.ask("POST", "/api/rename", { from: PAGE.replace("confluence", "alias"), to: "old-notes.md" });
    expect(status).toBe(400);
    expect((await kit.view()).changes).toEqual([]);
  });

  it("trashes a page like the copy itself does", async () => {
    expect((await kit.ask("POST", "/api/trash", { path: PAGE.replace("confluence", "alias") })).status).toBe(200);
    expect((await kit.view()).changes).toMatchObject([{ kind: "deleted", path: PAGE }]);
    await kit.push();
    expect(kit.fake.trash.has("204")).toBe(true);
  });
});

it("a page can still be updated from the folder around, and from inside the copy", async () => {
  const update = async (path: string, text: string): Promise<void> => {
    expect(await publish(path)).toMatchObject({ status: 200 });
    expect(kit.bodyOf("204")).toContain(text);
  };
  await kit.edit(PAGE, "old text", "first edit");
  await kit.reopen(await realpath(join(other, "..")));
  await update(`${other.split("/").at(-1)}/${PAGE}`, "first edit");
  await kit.edit(PAGE, "first edit", "second edit");
  await kit.reopen(join(other, "confluence"));
  await update("overview/old-notes.md", "second edit");
});
