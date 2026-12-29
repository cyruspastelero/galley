import { mkdir, rename, symlink } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { htmlToAdf } from "../src/confluence/adf.js";
import type { ImportedPage } from "../src/confluence/import.js";
import { PageLinks } from "../src/confluence/links.js";
import { DocEvents } from "../src/server/events.js";
import { progressChannels } from "../src/server/server.js";
import { connectAs, type Kit, openKit, SITE } from "./mirror-kit.js";

interface Folder {
  id: string;
  path: string;
  title: string;
  site: string;
  url: string;
  key: string;
}
interface Result {
  pages: (ImportedPage & { reviewPageId?: string })[];
  folder: Folder;
}

const endpoint = "/api/confluence/imported-folders";
const url = `https://${SITE}/wiki/spaces/7/folder/300`;
const story = "design/story.md";
let kit: Kit;

beforeAll(() => void htmlToAdf("<p>ready</p>"), 60_000);
beforeEach(async () => {
  kit = await openKit();
  kit.fake.folders.set("300", { title: "Design", parentId: "200" });
  kit.addPage("301", "Story", "First draft", "300");
});
afterEach(async () => {
  const writes = kit.writes();
  await kit.close();
  expect(writes).toBe(0);
});

const list = () => kit.ask<{ folders: Folder[] }>("GET", endpoint);
const refresh = (body: unknown) => kit.ask<Result>("POST", endpoint + "/sync", body);
const review = (result: Result) => result.pages.flatMap((item) => item.reviewPageId ? [[item.path, item.reviewPageId]] : []);
async function bring() {
  const result = await kit.ask<Result>("POST", "/api/confluence/import", { page: url });
  expect(result.status, result.body.error).toBe(200);
  expect(result.body.folder).toEqual({ id: "300", path: "design", title: "Design", site: SITE, url, key: expect.any(String) });
  return result.body;
}

it("a general push leaves unchanged folder copies out and offers an edited page for review only", async () => {
  await bring();
  expect((await kit.plan()).steps).toEqual([]);
  await kit.put(story, "# Story\n\nUpdated the draft.\n");
  expect((await kit.plan()).steps).toMatchObject([{ action: "blocked", path: story, reviewPageId: "301" }]);
  expect((await kit.push()).done).toEqual([]);
});

it("lists a single verified local folder after restart without contacting Confluence or disclosing the account", async () => {
  kit.addPage("302", "Notes", "Nested", "301");
  const first = await bring();
  expect(first.pages.map(({ path }) => path)).toEqual([story, "design/story/notes.md"]);
  expect(review(first)).toEqual([]);
  expect(first.folder.key).toMatch(/^[a-f0-9]+$/);
  expect(JSON.stringify(first)).not.toContain("me-1");
  expect(JSON.stringify(first)).not.toContain(kit.root);
  await kit.reopen();
  connectAs("");
  const before = kit.fake.requests.length;
  expect(await list()).toEqual({ status: 200, body: { folders: [first.folder] } });
  expect(kit.fake.requests).toHaveLength(before);
});

it("ignores Markdown claiming a source and leaves the ordinary page import response alone", async () => {
  await kit.put(story, `---\nfolder: ${url}\n---\n# Story\n`);
  const result = await kit.ask("POST", "/api/confluence/import", { page: `https://${SITE}/wiki/spaces/7/pages/204` });
  expect(result.status).toBe(200);
  expect(Object.keys(result.body)).toEqual(["pages"]);
  expect(await list()).toEqual({ status: 200, body: { folders: [] } });
  expect((await refresh({ path: "design", key: "not-a-source" })).status).not.toBe(200);
});

it("refreshes just the imported tree, preserving local edits and naming the exact pages eligible for review", async () => {
  kit.addPage("302", "Plan", "Plan here", "300");
  kit.addPage("303", "Timeline", "Before", "300");
  const { folder: { key, path } } = await bring();
  await kit.edit(story, "First draft", "Edited on this computer");
  await kit.edit("design/plan.md", "Plan here", "Edited on both sides");
  await kit.put("design/private.md", "# Private\n");
  await kit.put("elsewhere.md", "# Unrelated\n");
  kit.editPage("302", "Plan there");
  kit.editPage("303", "After");
  kit.addPage("304", "New idea", "New page", "300");
  const { body, status } = await refresh({ path, key });
  expect(status, body.error).toBe(200);
  expect(body.folder).toMatchObject({ key, path });
  expect(review(body).sort()).toEqual([["design/plan.md", "302"], [story, "301"]]);
  expect(await kit.read(story)).toContain("Edited on this computer");
  expect(await kit.read("design/plan.md")).toContain("Edited on both sides");
  expect(await kit.read("design/timeline.md")).toContain("After");
  expect(await kit.read("design/new-idea.md")).toContain("New page");
  expect(await kit.read("design/private.md")).toBe("# Private\n");
  expect(await kit.read("elsewhere.md")).toBe("# Unrelated\n");
});

it("a changed picture alone qualifies for an individual page review", async () => {
  kit.addPage("302", "Chart", "", "300", [
    { type: "mediaSingle", attrs: { layout: "center" }, content: [{ type: "media", attrs: { type: "file", id: "file-rate.png", collection: "c", alt: "Rate" } }] },
  ]);
  kit.fake.attachments.set("302", ["rate.png"]);
  const { folder: { key, path } } = await bring();
  const chart = "design/chart.md";
  const picture = /!\[Rate\]\((assets\/[^)]+\.png)\)/.exec(await kit.read(chart))![1]!;
  await kit.put("design/" + picture, "new picture bytes");
  expect(review((await refresh({ path, key })).body)).toEqual([[chart, "302"]]);
  expect(await kit.read("design/" + picture)).toBe("new picture bytes");
});

it("never offers updates for unreadable pages or pages that left the remote folder", async () => {
  kit.addPage("302", "Plan", "Local", "300");
  kit.addPage("303", "Timeline", "Still here", "300");
  const { folder: { key, path } } = await bring();
  await kit.edit(story, "First draft", "Edited here");
  await kit.edit("design/plan.md", "Local", "My plan");
  kit.movePage("302", "201");
  kit.fake.failures.set("/wiki/api/v2/pages/301", 403);
  const result = await refresh({ path, key });
  expect(result.status, result.body.error).toBe(200);
  expect(review(result.body)).toEqual([]);
  expect(result.body.pages).toContainEqual(expect.objectContaining({ path: "design/plan.md", result: "skipped", isUnread: true }));
  expect(await kit.read("design/plan.md")).toContain("My plan");
  expect(await kit.read(story)).toContain("Edited here");
});

it("rejects malformed, stale and redirected sync requests before any remote lookup", async () => {
  const { folder: { path, key } } = await bring();
  const before = kit.fake.requests.length;
  for (const bad of [
    {}, { path }, { path: null, key }, { path, key: 4 }, { path: "", key }, { path, key: "" }, { path: "../design", key },
    { path, key, page: url }, { path, key, url }, { path, key, site: SITE }, { path, key, folder: "elsewhere" }, { path, key, approval: key },
  ]) expect((await refresh(bad)).status).toBe(400);
  expect((await kit.ask("POST", endpoint + "/sync?site=other.atlassian.net", { path, key })).status).toBe(400);
  expect((await refresh({ path, key: key + "0" })).status).toBe(409);
  expect((await refresh({ path: "other", key })).status).toBe(409);
  expect(kit.fake.requests).toHaveLength(before);
});

it("checks the current account for the saved site even when a connection was cached during import", async () => {
  const { folder: { path, key } } = await bring();
  kit.editPage("301", "Other account");
  kit.fake.settings.accountId = "someone-else";
  expect(await refresh({ path, key })).toMatchObject({ status: 409, body: { code: "wrong-account" } });
  connectAs("another.atlassian.net");
  expect(await refresh({ path, key })).toMatchObject({ status: 409, body: { code: "wrong-site" } });
  expect(await kit.read(story)).toContain("First draft");
});

it.each(["private", "design"])("will not follow a folder through a symlink to %s within the same workspace", async (target) => {
  const { folder: { path, key } } = await bring();
  await rename(join(kit.root, path), join(kit.root, "private"));
  await symlink(target, join(kit.root, path));
  kit.editPage("301", "New version");
  const before = kit.fake.requests.length;
  expect((await list()).body.folders).toEqual([]);
  expect((await refresh({ path, key })).status).toBe(409);
  expect(kit.fake.requests).toHaveLength(before);
  expect(await kit.read("private/story.md")).toContain("First draft");
});

it("binds the key to the open workspace even when another workspace contains the same folder and page IDs", async () => {
  const { folder: { path, key } } = await bring();
  const other = join(kit.root, "..", "second");
  await mkdir(other);
  await kit.reopen(other);
  const next = await bring();
  expect(next.folder.key).not.toBe(key);
  expect((await refresh({ path, key })).status).toBe(409);
});

it("refuses two conflicting saved owners for the same local folder", async () => {
  kit.addPage("302", "Plans", "Plans", "300");
  const { folder: { path, key } } = await bring();
  const links = new PageLinks(kit.root, "sources");
  const file = "design/plans.md";
  const record = (await links.all())[file]!;
  await links.set(file, { ...record, source: { ...record.source!, folder: { ...record.source!.folder!, id: "777" } } });
  expect((await list()).body.folders).toEqual([]);
  expect((await refresh({ path, key })).status).toBe(409);
});

it("never presents a damaged source address as the link to a folder", async () => {
  const { folder: { path, key } } = await bring();
  const links = new PageLinks(kit.root, "sources");
  const record = (await links.all())[story]!;
  await links.set(story, { ...record, source: { ...record.source!, folder: { ...record.source!.folder!, spaceKey: "../7" } } });
  const before = kit.fake.requests.length;
  expect((await list()).body.folders).toEqual([]);
  expect((await refresh({ path, key })).status).toBe(409);
  expect(kit.fake.requests).toHaveLength(before);
});

it("opening an imported folder as another workspace cannot quietly change the root of the same import", async () => {
  kit.deletePage("301");
  kit.fake.folders.set("302", { title: "Design", parentId: "300" });
  kit.addPage("303", "Notes", "Keep", "302");
  await bring();
  expect(await kit.read("design/design/notes.md")).toContain("Keep");
  await kit.reopen(join(kit.root, "design"));
  expect((await list()).body.folders).toEqual([]);
});

it("refreshes a My docs folder beside a mirror without updating the mirror copy", async () => {
  await kit.start();
  const { folder: { path, key } } = await bring();
  const remote = "confluence/overview/design/story.md";
  const before = await kit.read(remote);
  kit.editPage("301", "Only this copy");
  expect((await refresh({ path, key })).status).toBe(200);
  expect(await kit.read(story)).toContain("Only this copy");
  expect(await kit.read(remote)).toBe(before);
  expect((await kit.plan()).steps).toEqual([]);
});

it("shows reading and saving progress for import and refresh and clears it even on failure", async () => {
  const events = vi.spyOn(DocEvents.prototype, "report");
  const { folder: { path, key } } = await bring();
  for (const operation of ["import", "refresh"]) {
    if (operation === "refresh") await refresh({ path, key });
    const values = events.mock.calls.map(([value]) => value);
    expect(values).toContainEqual(expect.objectContaining({ phase: "reading", total: 1 }));
    expect(values).toContainEqual(expect.objectContaining({ phase: "saving", completed: 1, total: 1 }));
    expect(values.at(-1)).toBeNull();
    events.mockClear();
  }
  kit.fake.folders.delete("300");
  expect((await refresh({ path, key })).status).not.toBe(200);
  expect(events.mock.calls.at(-1)).toEqual([null]);
});

it("an overlapping import leaves the latest personal space progress visible when it finishes", () => {
  const report = vi.fn();
  const channel = progressChannels(report);
  const mirror = channel();
  const folder = channel();
  const another = channel();
  const start = { phase: "reading" as const, completed: 1, total: 6, path: "a.md" };
  const reading = { ...start, path: "b.md" };
  const saving = { ...start, phase: "saving" as const, path: "c.md" };
  const later = { ...start, completed: 5 };
  mirror(start);
  folder(reading);
  another(saving);
  mirror(later);
  folder(null);
  another(null);
  mirror(null);
  expect(report.mock.calls).toEqual([[start], [reading], [saving], [later], [null]]);
});

it("an initial folder with no readable pages returns an explanation and no local source", async () => {
  kit.deletePage("301");
  const result = await kit.ask("POST", "/api/confluence/import", { page: url });
  expect(result).toMatchObject({ status: 400, body: { error: "This Confluence folder has no readable pages." } });
  expect((await list()).body.folders).toEqual([]);
});
