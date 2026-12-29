import { readdir, rename, symlink } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { htmlToAdf } from "../src/confluence/adf.js";
import { PageLinks } from "../src/confluence/links.js";
import type { PushPlan } from "../src/confluence/push.js";
import { DocStore } from "../src/server/store.js";
import { type Kit, kinds, openKit } from "./mirror-kit.js";

let kit: Kit;
let links: PageLinks;
const plans = "overview/plans";
const refunds = plans + "/refunds.md";
const sibling = "overview/old-notes.md";
const file = (path: string) => join(kit.root, "confluence", path);
const read = (path: string) => kit.read("confluence/" + path);
const review = (folder: string | null = "confluence/" + plans) => kit.ask<PushPlan>("POST", "/api/mirror/bulk/plan", { folder });

beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);
beforeEach(async () => {
  kit = await openKit();
  await kit.start();
  links = new PageLinks(file(""));
});
afterEach(() => kit.close());

it.each([null, "confluence/" + plans])("never saves a page that leaves the personal space after listing in %s", async (folder) => {
  const before = await read(refunds);
  kit.editPage("202", "Only on the team page");
  kit.fake.hooks.push({ method: "GET", path: /pages\/202$/, change: () => { kit.fake.pages.get("202")!.spaceId = "99"; } });
  const answer = await review(folder);
  expect(await read(refunds)).toBe(before);
  expect((await links.all())[refunds]?.spaceId).toBe("7");
  expect(answer.status).toBe(409);
  expect(answer.body.error).toContain("personal space");
  expect(kit.writes()).toBe(0);
});

it("keeps a newly listed page out if it moves to a sibling while the selection is loading", async () => {
  kit.addPage("600", "New article", "Only in the other branch", "201");
  kit.fake.hooks.push({ method: "GET", path: /pages\/600$/, change: () => kit.movePage("600", "204") });
  const answer = await review();
  expect(await kit.docs()).not.toContain("confluence/" + plans + "/new-article.md");
  expect(answer.status).toBe(409);
  expect(answer.body.error).toContain("folder");
  expect(kit.writes()).toBe(0);
});

it("makes the path of an empty Confluence folder usable by an agent only in the selected branch", async () => {
  kit.fake.folders.set("300", { title: "Archive", parentId: "201" });
  kit.fake.folders.set("301", { title: "Elsewhere", parentId: "200" });
  const answer = await review();
  expect(answer.status, answer.body.error).toBe(200);
  expect(answer.body.steps).toEqual([]);
  expect(await readdir(file(plans + "/archive"))).toEqual([]);
  await expect(readdir(file("overview/elsewhere"))).rejects.toMatchObject({ code: "ENOENT" });
  await kit.sync();
  expect(await readdir(file("overview/elsewhere"))).toEqual([]);
  expect(kit.writes()).toBe(0);
});

it("never creates a nested empty Confluence folder through a local link to a sibling", async () => {
  await kit.put("confluence/overview/unrelated/other.md", "# Other\n");
  await symlink(file("overview/unrelated"), file(plans + "/archive"), "dir");
  kit.fake.folders.set("300", { title: "Archive", parentId: "201" });
  kit.fake.folders.set("301", { title: "Nested", parentId: "300" });
  const answer = await review();
  expect(await readdir(file("overview/unrelated"))).toEqual(["other.md"]);
  expect(answer.status).toBeGreaterThanOrEqual(400);
  expect(kit.writes()).toBe(0);
});

it("keeps an outside page moved here even if someone trashed it online", async () => {
  const target = plans + "/old-notes.md";
  const before = await read(sibling);
  await rename(file(sibling), file(target));
  kit.deletePage("204");
  const answer = await review();
  expect(await kit.docs()).toContain("confluence/" + target);
  expect(await read(target)).toBe(before);
  expect(answer.status).toBe(409);
  expect((await links.all())[sibling]?.pageId).toBe("204");
  expect(kit.writes()).toBe(0);
});

it("refuses a move out of the selected folder before changing any local files", async () => {
  await rename(file(refunds), file("overview/refunds.md"));
  kit.editPage("203", "incoming change");
  const answer = await review();
  expect(answer.status).toBe(409);
  expect(answer.body.error).toContain("whole personal space");
  expect(await read(plans + "/payouts.md")).toContain("payout text");
  expect((await links.all())[refunds]?.pageId).toBe("202");
  expect(kit.writes()).toBe(0);
});

it("guards a crossing even after the page link moved with its file", async () => {
  const target = plans + "/old-notes.md";
  expect((await kit.ask("POST", "/api/rename", { from: "confluence/" + sibling, to: "confluence/" + target })).status).toBe(200);
  kit.deletePage("204");
  const answer = await review();
  expect(await kit.docs()).toContain("confluence/" + target);
  expect(answer.status).toBe(409);
  expect(kit.writes()).toBe(0);
});

async function unfinished(path: string): Promise<void> {
  const link = (await links.all())[path]!;
  const title = kit.fake.pages.get(link.pageId)!.title;
  const temporary = title + " pending";
  kit.addPage("300", temporary, "copy", kit.fake.pages.get(link.pageId)!.parentId);
  await links.set(path, { ...link, replacement: { from: link.pageId, fromUrl: link.url, version: link.version, to: "300", temporary, title } });
}

it("allows review when a sibling has an unfinished replacement", async () => {
  await unfinished(sibling);
  kit.editPage("203", "incoming change");
  await kit.edit("confluence/" + refunds, "refund text", "my edit");
  const answer = await review();
  expect(answer.status, answer.body.error).toBe(200);
  expect(kinds(answer.body.steps)).toEqual(["update Refunds"]);
  expect(await read(plans + "/payouts.md")).toContain("incoming change");
  expect((await links.all())[sibling]?.replacement?.to).toBe("300");
  expect(await kit.docs()).toHaveLength(5);
  expect(kit.writes()).toBe(0);
});

it("still points out an unfinished replacement inside the selected folder", async () => {
  await unfinished(refunds);
  const answer = await review();
  expect(answer.body.error).toContain("not replaced yet");
  expect(await kit.docs()).toHaveLength(5);
  expect(kit.writes()).toBe(0);
});

it.each([null, "confluence/" + plans])("does not rewrite a sibling through a symbolic link during a remote move in %s", async (folder) => {
  const outside = "# Old notes\n\n[Refunds](refunds.md)\n";
  await kit.put("confluence/" + sibling, outside);
  await symlink(file(sibling), file(plans + "/alias.md"));
  kit.movePage("202", "203");
  await review(folder);
  expect(await read(sibling)).toBe(outside);
  expect(kit.writes()).toBe(0);
});

it.each([null, "confluence/" + plans])("does not import an update through a symbolic link to a sibling in %s", async (folder) => {
  const before = await read(refunds);
  await kit.put("confluence/" + sibling, before);
  await rename(file(refunds), join(kit.root, "outside.md"));
  await symlink(file(sibling), file(refunds));
  kit.editPage("202", "new remote data");
  const answer = await review(folder);
  expect(await read(sibling)).toBe(before);
  expect(answer.status).toBeGreaterThanOrEqual(400);
  expect(kit.writes()).toBe(0);
});

it.each([null, "confluence/" + plans])("does not create an incoming page through a folder link to a sibling in %s", async (folder) => {
  await kit.put("confluence/overview/unrelated/other.md", "# Other\n");
  await symlink(file("overview/unrelated"), file(plans + "/payouts"), "dir");
  kit.addPage("300", "Incoming", "new data", "203");
  const answer = await review(folder);
  expect(await kit.docs()).not.toContain("confluence/overview/unrelated/incoming.md");
  expect(answer.status).toBeGreaterThanOrEqual(400);
  expect(kit.writes()).toBe(0);
});

it("does not download a picture through an assets folder linked to a sibling", async () => {
  await kit.put("confluence/overview/unrelated/other.md", "# Other\n");
  await symlink(file("overview/unrelated"), file(plans + "/assets"), "dir");
  kit.fake.attachments.set("300", ["chart.png"]);
  kit.addPage("300", "Incoming", "", "201", [{
    type: "mediaSingle",
    content: [{ type: "media", attrs: { type: "file", id: "file-chart.png", collection: "contentId-300", alt: "Chart" } }],
  }]);
  const answer = await review();
  expect(await readdir(file("overview/unrelated"))).toEqual(["other.md"]);
  expect(answer.status).toBeGreaterThanOrEqual(400);
  expect(kit.writes()).toBe(0);
});

it("still saves a picture in a new folder and keeps the file on a repeat import", async () => {
  const store = await DocStore.open(file(""));
  const path = plans + "/assets/chart.png";
  await store.addFile(path, Buffer.from("first"));
  await store.addFile(path, Buffer.from("later"));
  expect((await store.readFile(path)).toString()).toBe("first");
});
