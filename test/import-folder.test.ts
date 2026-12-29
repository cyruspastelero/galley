import { renameSync, symlinkSync } from "node:fs";
import { mkdtemp, mkdir, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { htmlToAdf } from "../src/confluence/adf.js";
import { ConfluenceClient } from "../src/confluence/client.js";
import { ImportError, Importer, type ImportOptions, parsePageLink } from "../src/confluence/import.js";
import { ImportSources } from "../src/confluence/import-source.js";
import { type ImportedFolder, PageLinks } from "../src/confluence/links.js";
import { DocStore } from "../src/server/store.js";
import { startFakeConfluence } from "./fake-confluence.js";

const site = "acme.atlassian.net";
const url = `https://${site}/wiki/spaces/7/folder/300`;
const folder = { id: "300", path: "design", title: "Design", spaceKey: "7" };
const syncFolder = { id: "300", path: "design", spaceId: "7" };

it("parses only a trusted folder address and keeps its exact space key", () => {
  expect(parsePageLink(url + "?source=copy#section", site)).toEqual({ folderId: "300", spaceKey: "7" });
  expect(parsePageLink(`https://${site}/wiki/spaces/%7Eabc/folders/301/`, site)).toEqual({ folderId: "301", spaceKey: "~abc" });
  for (const unsafe of [
    url.replace("https:", "http:"), url.replace(site, "other.atlassian.net"), url.replace(site, "user@" + site),
    url.replace(site, site + ":8080"), url.replace("/7/", "/a%2Fb/"), url.replace("/7/", "/%ZZ/"), url + "/children", url + "x",
  ]) expect(() => parsePageLink(unsafe, site)).toThrow(ImportError);
});

describe("importing a Confluence folder", () => {
  let fake: Awaited<ReturnType<typeof startFakeConfluence>>;
  let store: DocStore;
  let client: ConfluenceClient;
  let links: PageLinks;
  let roots: ImportedFolder[];
  let verified: string[];

  const importFolder = (options: Partial<ImportOptions> = {}, address = url, account = "me-1") => {
    const importer = new Importer(client, site, store, new PageLinks(store.root), new ImportSources(client, account, false));
    return importer.run(address, {
      folder: "", children: true, onFolder: (value) => roots.push(value),
      onVerifiedPage: (id, path, version) => verified.push(`${id}:${path}@${version}`), ...options,
    });
  };
  const page = (id: string, title: string, parentId = "300", body = title, version = 1) => {
    fake.pages.set(id, { id, title, parentId, spaceId: "7", version, body: htmlToAdf(`<p>${body}</p>`) });
  };
  const docs = async () => (await store.list()).map(({ path }) => path).sort();
  const read = async (path: string) => (await store.read(path)).markdown;
  beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);
  beforeEach(async () => {
    store = await DocStore.open(await mkdtemp(join(tmpdir(), "galley-import-folder-")));
    fake = await startFakeConfluence();
    client = new ConfluenceClient({ site, email: "sam@example.com", token: "test-only" }, fake.url, undefined, ({ hostname }) => hostname === "localhost");
    links = new PageLinks(store.root, "sources");
    roots = [];
    verified = [];
    fake.folders.set("300", { title: "Design", parentId: "200" });
  });
  afterEach(async () => {
    await fake.close();
    await rm(store.root, { recursive: true, force: true });
  });

  it("imports nested pages and folders, rewrites their links, and keeps copies out of generic pushes", async () => {
    page("200", "Outside", "");
    page("301", "Story", "300", `<a href="https://${site}/wiki/spaces/7/pages/304">See details</a>`);
    page("302", "Decision", "301");
    fake.folders.set("303", { title: "Archive", parentId: "302" });
    page("304", "Details", "303");
    fake.folders.set("305", { title: "Board", type: "whiteboard", parentId: "300" });
    page("306", "Out of scope", "305");
    const results = await importFolder();
    expect(results.every(({ result }) => result === "created")).toBe(true);
    expect(roots).toEqual([{ ...folder, root: store.root }]);
    expect(await docs()).toEqual(["design/story.md", "design/story/decision.md", "design/story/decision/archive/details.md"]);
    expect(await read("design/story.md")).toContain("[See details](story/decision/archive/details.md)");
    expect((await links.all())["design/story/decision/archive/details.md"]).toMatchObject({
      site, pageId: "304", spaceId: "7", source: { accountId: "me-1", detached: false, reviewOnly: true, folder, trail: ["7", "Design", "Story", "Decision", "Archive"] },
    });
    expect((await new PageLinks(store.root).all())["design/story.md"]?.source?.reviewOnly).toBe(true);
    expect(fake.requests.some(({ method, path }) => method !== "GET" || path.endsWith("/pages/306"))).toBe(false);
  });

  it("shows the pages found and the branches being verified during a nested import", async () => {
    page("301", "Story");
    page("302", "Details", "301");
    const progress: unknown[] = [];
    await importFolder({ onProgress: (value) => progress.push(value) });
    expect(progress).toContainEqual({ phase: "listing", completed: 2, total: 0, path: "design/story/details" });
    expect(progress).toContainEqual({ phase: "checking", completed: 1, total: 2, path: "design/story" });
    expect(progress.at(-1)).toMatchObject({ phase: "saving", completed: 2, total: 2 });
  });

  it("reuses the verified local root after a rename and adds new descendants without duplicate files", async () => {
    page("301", "Story");
    await importFolder();
    fake.folders.get("300")!.title = "Research";
    page("301", "Story renamed", "300", "New text", 2);
    page("302", "Added", "301");
    expect(await importFolder()).toMatchObject([{ path: "design/story.md", result: "updated" }, { path: "design/story/added.md", result: "created" }]);
    expect(roots.at(-1)).toEqual({ ...folder, root: store.root, title: "Research" });
    expect(await read("design/story.md")).toContain("New text");
    expect((await importFolder({ syncFolder })).every((item) => item.result === "unchanged")).toBe(true);
    expect(await docs()).toEqual(["design/story.md", "design/story/added.md"]);
  });

  it("keeps a standalone import separate in both directions and avoids existing or mirrored paths", async () => {
    page("301", "Story");
    await importFolder({}, "301");
    await store.create("design/mine.md", "# Mine");
    await importFolder({ avoid: ["design-300"] });
    const root = roots[0]!.path;
    expect(["design", "design-300"]).not.toContain(root);
    expect(await docs()).toContain(root + "/story.md");
    page("301", "Story", "300", "Edited", 2);
    await importFolder({ avoid: ["design-300"] });
    expect(await read("story.md")).not.toContain("Edited");
    expect(await read(root + "/story.md")).toContain("Edited");
    expect(await importFolder({}, "301")).toMatchObject([{ path: "story.md", result: "updated" }]);
    expect(await read("design/mine.md")).toBe("# Mine");
  });

  it("keeps changed local Markdown and omits moved or unreadable pages from verified membership", async () => {
    page("301", "Edited");
    page("302", "Gone");
    page("303", "Hidden");
    await importFolder();
    verified = [];
    await writeFile(join(store.root, "design/edited.md"), "# Mine\n");
    page("301", "Edited", "300", "Remote", 2);
    fake.pages.get("302")!.parentId = "999";
    fake.failures.set("/wiki/api/v2/pages/303", 403);
    const results = await importFolder({ syncFolder });
    expect(results).toHaveLength(3);
    expect(results.every((item) => item.result === "skipped")).toBe(true);
    expect(results.find((item) => item.path === "design/gone.md")?.reason).toMatch(/no longer/);
    expect(verified).toEqual(["301:design/edited.md@2"]);
    expect(await read("design/edited.md")).toBe("# Mine\n");
    expect(await docs()).toEqual(["design/edited.md", "design/gone.md", "design/hidden.md"]);
  });

  it("reports an empty first import and preserves previously recorded pages on an empty refresh", async () => {
    await expect(importFolder()).rejects.toThrow(/no readable pages/i);
    expect(roots).toEqual([]);
    expect(await readdir(store.root)).toEqual([]);
    page("301", "Story");
    await importFolder();
    fake.pages.clear();
    expect(await importFolder({ syncFolder })).toMatchObject([{ path: "design/story.md", result: "skipped", isUnread: true }]);
    expect(await docs()).toEqual(["design/story.md"]);
  });

  it("rejects a different account, space, folder, local path or mirror before touching a saved copy", async () => {
    page("301", "Story");
    await importFolder();
    page("301", "Story", "300", "Changed", 2);
    await expect(importFolder({}, url, "other")).rejects.toThrow();
    await expect(importFolder({ syncFolder: { ...syncFolder, id: "301" } })).rejects.toThrow();
    await expect(importFolder({ syncFolder: { ...syncFolder, path: "other" } })).rejects.toThrow();
    await expect(importFolder({ syncFolder: { ...syncFolder, spaceId: "8" } })).rejects.toThrow();
    await expect(importFolder({ syncFolder, avoid: ["design"] })).rejects.toThrow();
    await expect(importFolder({ syncFolder }, "301")).rejects.toThrow();
    fake.folders.get("300")!.spaceId = "8";
    await expect(importFolder({}, url.replace("/7/", "/8/"))).rejects.toThrow();
    expect(await read("design/story.md")).not.toContain("Changed");
  });

  it("rejects missing or redirected local roots even if they point inside this workspace", async () => {
    page("301", "Story");
    await importFolder();
    await rename(join(store.root, "design"), join(store.root, "elsewhere"));
    await expect(importFolder({ syncFolder })).rejects.toThrow();
    await symlink("elsewhere", join(store.root, "design"));
    page("301", "Story", "300", "Changed", 2);
    await expect(importFolder({ syncFolder })).rejects.toThrow();
    expect(await read("elsewhere/story.md")).not.toContain("Changed");
  });

  it("does not reinterpret relative folder paths after opening a nested workspace with the same name", async () => {
    fake.folders.set("302", { title: "Design", parentId: "300" });
    page("303", "Story", "302");
    await importFolder();
    page("303", "Story", "302", "Changed", 2);
    const nested = await store.within("design");
    const importer = new Importer(client, site, nested, new PageLinks(nested.root));
    await expect(importer.run(url, { folder: "", children: true })).rejects.toThrow(/workspace/);
    expect(await read("design/design/story.md")).not.toContain("Changed");
  });

  it("does not refresh through a file link that appeared while the body was being read", async () => {
    page("301", "Story");
    await importFolder();
    const before = await read("design/story.md");
    await store.create("design/mine.md", before);
    page("301", "Story", "300", "Changed", 2);
    fake.hooks.push({ method: "GET", path: /pages\/301$/, change: () => {
      const path = join(store.root, "design/story.md");
      renameSync(path, path + ".old");
      symlinkSync("mine.md", path);
    } });
    expect(await importFolder({ syncFolder })).toMatchObject([{ result: "skipped" }]);
    expect(await read("design/mine.md")).toBe(before);
  });

  it("preserves edited pictures and retries failed downloads beside a mirrored space", async () => {
    page("301", "Story");
    fake.pages.get("301")!.body.content.push({ type: "mediaSingle", content: [
      { type: "media", attrs: { type: "file", id: "file-a.png", collection: "c", alt: "Rate" } },
    ] });
    fake.attachments.set("301", ["a.png"]);
    const importer = new Importer(client, site, store, links, new ImportSources(client, "me-1", true));
    const pull = () => importer.run(url, { folder: "", children: true, avoid: ["design"] });
    fake.failures.set("/media/file", 500);
    expect((await pull())[0]?.lost).toContain("attached files");
    fake.failures.clear();
    expect((await pull())[0]?.result).toBe("updated");
    expect((await links.all())["design-300/story.md"]?.source).toMatchObject({ detached: true, reviewOnly: true });
    expect(await new PageLinks(store.root).all()).toEqual({});
    const assets = join(store.root, "design-300/assets");
    await writeFile(join(assets, (await readdir(assets))[0]!), "my edited picture");
    page("301", "Story", "300", "Changed", 2);
    expect((await pull())[0]?.reason).toMatch(/picture changed/);
    expect(await read("design-300/story.md")).toContain("![Rate](assets/");
  });

  it.each(["space", "type", "page parent", "earlier page parent", "nested folder parent"])("checks %s against the selected folder before saving anything", async (change) => {
    page("301", "First");
    fake.folders.set("302", { title: "Branch", parentId: "300" });
    page("303", "Nested", "302");
    if (change === "space") fake.folders.get("300")!.spaceId = "9";
    if (change === "type") fake.folders.get("300")!.type = "whiteboard";
    if (change === "page parent") fake.hooks.push({ method: "GET", path: /pages\/303$/, change: () => { fake.pages.get("303")!.parentId = "999"; } });
    if (change === "earlier page parent") fake.hooks.push({ method: "GET", path: /pages\/303$/, change: () => { fake.pages.get("301")!.parentId = "999"; } });
    if (change === "nested folder parent") fake.hooks.push({ method: "GET", path: /pages\/303$/, change: () => { fake.folders.get("302")!.parentId = "999"; } });
    await expect(importFolder()).rejects.toThrow();
    expect(await docs()).toEqual([]);
    expect(verified).toEqual([]);
  });

  it("disambiguates colliding names including agent files, folders, page titles and index", async () => {
    page("301", "Agents");
    page("302", "Index");
    page("303", "Plan A");
    page("304", "Plan-A");
    fake.folders.set("305", { title: "Plan A", parentId: "300" });
    page("306", "Deep", "305");
    await mkdir(join(store.root, "drafts"));
    const items = await importFolder({ folder: "drafts" });
    expect(items).toHaveLength(5);
    expect(items.every(({ result }) => result === "created")).toBe(true);
    expect(await docs()).toEqual([
      "drafts/design/agents-301.md", "drafts/design/index-302.md", "drafts/design/plan-a-304.md",
      "drafts/design/plan-a-305/deep.md", "drafts/design/plan-a.md",
    ]);
  });
});
