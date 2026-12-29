import { mkdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { PushPlan, PushResult } from "../src/confluence/push.js";
import { type Kit, kinds, openKit, SITE } from "./mirror-kit.js";

let kit: Kit;
const top = "confluence/overview";
const plans = top + "/plans";
const refunds = plans + "/refunds.md";
const payouts = plans + "/payouts.md";
const other = top + "/old-notes.md";
const review = (folder: string | null) => kit.ask<PushPlan>("POST", "/api/mirror/bulk/plan", { folder });
const apply = (folder: string | null, approval: string) => kit.ask<PushResult>("POST", "/api/mirror/bulk", { folder, approval, pictures: {} });

beforeEach(async () => {
  kit = await openKit();
});
afterEach(() => kit.close());

it("requires an existing personal copy and an explicit folder or whole-space choice", async () => {
  expect((await review(null)).body.code).toBe("no-mirror");
  expect(kit.fake.requests).toHaveLength(0);
  await kit.start();
  for (const folder of ["", "private", "confluence-sibling", "confluence/../private", "confluence//overview", "confluence/.galley", "confluence/unknown"]) {
    expect((await review(folder)).status, folder).toBeGreaterThanOrEqual(400);
  }
  expect((await kit.ask("POST", "/api/mirror/bulk/plan", {})).status).toBe(400);
  expect((await kit.ask("POST", "/api/mirror/bulk/plan", { folder: null, spaceId: "8" })).status).toBe(400);
  await kit.setSynced(false);
  expect((await review(null)).body.code).toBe("unsynced");
  expect(kit.writes()).toBe(0);
});

it("can review just the added document without publishing any pending sibling", async () => {
  await kit.start();
  await kit.edit(refunds, "refund text", "left for later");
  await kit.put("launch.md", "# Launch\n\nNew release.\n");
  const moved = await kit.ask("POST", "/api/mirror/add", { path: "launch.md", under: plans + ".md", underId: "201" });
  expect(moved.body).toEqual({ path: plans + "/launch.md" });
  const branch = plans + "/launch";
  const plan = await review(branch);
  expect(plan.status, plan.body.error).toBe(200);
  expect(kinds(plan.body.steps)).toEqual(["create Launch"]);
  expect((await apply(branch, plan.body.approval)).body.failed).toBeNull();
  expect(kit.byTitle("Launch")?.parentId).toBe("201");
  expect(kit.bodyOf("202")).toContain("refund text");
});

it("does not include an unrelated pending deletion when a moved doc reuses that filename", async () => {
  await kit.start();
  await kit.ask("POST", "/api/trash", { path: other });
  await kit.put("old-notes.md", "# New article\n");
  const added = await kit.ask<{ path: string }>("POST", "/api/mirror/add", { path: "old-notes.md", under: null });
  const branch = added.body.path.slice(0, -3);
  const plan = await review(branch);
  expect(kinds(plan.body.steps)).toEqual(["create New article"]);
  expect((await apply(branch, plan.body.approval)).body.failed).toBeNull();
  expect(kit.fake.pages.has("204")).toBe(true);
  expect(kinds((await kit.view()).changes)).toEqual(["deleted Old notes"]);
});

it("leaves the page link of a file already moved by an agent available for its own sync", async () => {
  await kit.start();
  await rename(join(kit.root, other), join(kit.root, plans, "old-notes.md"));
  await kit.put("old-notes.md", "# New article\n");
  const added = await kit.ask("POST", "/api/mirror/add", { path: "old-notes.md", under: null });
  expect(added.body).toEqual({ path: top + "/old-notes-2.md" });
  const plan = await review(null);
  expect(kinds(plan.body.steps)).toEqual(["create New article", "move Old notes"]);
  expect(kit.writes()).toBe(0);
});

it("keeps an empty Confluence folder separate from a local doc with the same filename", async () => {
  kit.fake.folders.set("300", { title: "Archive", parentId: "200" });
  await kit.start();
  await kit.put("archive.md", "# Archive policy\n");
  const added = await kit.ask("POST", "/api/mirror/add", { path: "archive.md", under: top + ".md", underId: "200" });
  expect(added.body).toEqual({ path: top + "/archive-2.md" });
  expect((await kit.view()).folderIds[top + "/archive"]).toBe("300");
  const plan = await review(top + "/archive-2");
  expect(kinds(plan.body.steps)).toEqual(["create Archive policy"]);
  expect(kit.writes()).toBe(0);
});

it.each([
  { spaceId: "99", parentId: "200", change: "leaves the personal space" },
  { spaceId: "7", parentId: "201", change: "moves under a different page" },
])("stops if the selected folder $change after review", async ({ spaceId, parentId }) => {
  kit.fake.folders.set("300", { title: "Archive", parentId: "200" });
  await kit.start();
  await kit.put("article.md", "# New article\n");
  const folder = top + "/archive";
  const moved = await kit.ask("POST", "/api/mirror/add", { path: "article.md", under: folder, underId: "300" });
  expect(moved.body).toEqual({ path: folder + "/article.md" });
  const branch = folder + "/article";
  const plan = await review(branch);
  expect(kinds(plan.body.steps)).toEqual(["create New article"]);
  kit.fake.folders.set("300", { title: "Archive", parentId, spaceId });
  const result = await apply(branch, plan.body.approval);
  expect(kit.writes()).toBe(0);
  expect(result.body.failed?.reason).toContain("parent");
  expect(kit.byTitle("New article")).toBeUndefined();
});

it("checks the position of a parent page outside the added document's review", async () => {
  await kit.start();
  await kit.put("article.md", "# New article\n");
  const moved = await kit.ask("POST", "/api/mirror/add", { path: "article.md", under: plans + ".md", underId: "201" });
  expect(moved.body).toEqual({ path: plans + "/article.md" });
  const branch = plans + "/article";
  const plan = await review(branch);
  expect(kinds(plan.body.steps)).toEqual(["create New article"]);
  kit.movePage("201", "204");
  const result = await apply(branch, plan.body.approval);
  expect(kit.writes()).toBe(0);
  expect(result.body.failed?.reason).toContain("parent");
});

it("brings in and sends only changes inside the selected folder, including its parent page", async () => {
  await kit.start();
  kit.editPage("203", "new remote payout");
  kit.editPage("204", "outside change");
  kit.addPage("300", "New inside", "inside text", "201");
  kit.addPage("301", "New outside", "outside text", "200");
  await kit.edit(refunds, "refund text", "inside edit");
  await kit.edit(plans + ".md", "all plans", "quarterly plans");
  await kit.put(top + "/plans-old/private.md", "# Unrelated");
  await kit.put("private.md", "# Local document");
  const plan = await review(plans);
  expect(plan.status, plan.body.error).toBe(200);
  expect(kinds(plan.body.steps).sort()).toEqual(["update Plans", "update Refunds"]);
  expect(await kit.read(payouts)).toContain("new remote payout");
  expect(await kit.read(plans + "/new-inside.md")).toContain("inside text");
  expect(await kit.read(other)).toContain("old text");
  expect(await kit.docs()).not.toContain(top + "/new-outside.md");
  expect(kit.writes()).toBe(0);
  const result = await apply(plans, plan.body.approval);
  expect(result.body.failed, result.body.error).toBeNull();
  expect(kit.bodyOf("202")).toContain("inside edit");
  expect(kit.bodyOf("201")).toContain("quarterly plans");
  expect(kit.byTitle("Unrelated")).toBeUndefined();
  expect(kit.byTitle("Local document")).toBeUndefined();
  expect(await kit.read(other)).toContain("old text");
  expect(await kit.docs()).not.toContain(top + "/new-outside.md");
  await kit.sync();
  expect(await kit.read(other)).toContain("outside change");
  expect(await kit.read(top + "/new-outside.md")).toContain("outside text");
});

it("matches a file moved by an agent and a second run leaves both copies alone", async () => {
  await kit.start();
  const target = top + "/refunds.md";
  await rename(join(kit.root, refunds), join(kit.root, target));
  await kit.put("mine.md", "# Do not publish");
  const first = await review(null);
  expect(first.status, first.body.error).toBe(200);
  expect(kinds(first.body.steps)).toEqual(["move Refunds"]);
  expect(kit.writes()).toBe(0);
  const result = await apply(null, first.body.approval);
  expect(result.body.failed, result.body.error).toBeNull();
  expect(kit.fake.pages.get("202")?.parentId).toBe("200");
  expect(kit.fake.pages.get("202")?.version).toBe(3);
  expect(kit.fake.trash.size).toBe(0);
  const writes = kit.writes();
  const before = await stat(join(kit.root, target));
  const next = await review(null);
  expect(next.body.steps).toEqual([]);
  expect((await stat(join(kit.root, target))).mtimeMs).toBe(before.mtimeMs);
  expect(kit.writes()).toBe(writes);
});

it("keeps links and pictures working when an agent moves a whole branch with the shell", async () => {
  const connect = (from: string, to: string) => kit.fake.pages.get(from)!.body.content.push({
    type: "paragraph",
    content: [{ type: "text", text: "See also", marks: [{ type: "link", attrs: { href: `https://${SITE}/wiki/spaces/7/pages/${to}` } }] }],
  });
  connect("200", "202");
  connect("202", "204");
  kit.fake.attachments.set("201", ["chart.png"]);
  kit.fake.pages.get("201")!.body.content.push({
    type: "mediaSingle",
    content: [{ type: "media", attrs: { type: "file", id: "file-chart.png", collection: "contentId-201", alt: "Chart" } }],
  });
  await kit.start();
  const next = top + "/old-notes/plans";
  await mkdir(join(kit.root, top, "old-notes"));
  for (const suffix of [".md", ""]) await rename(join(kit.root, plans + suffix), join(kit.root, next + suffix));
  await kit.put(top + "/already-fixed.md", "# Edited\n\n[Refunds](old-notes/plans/refunds.md#top)\n");
  const plan = await review(null);
  expect(plan.status, plan.body.error).toBe(200);
  expect(await kit.read(top + ".md")).toContain("(overview/old-notes/plans/refunds.md)");
  expect(await kit.read(next + "/refunds.md")).toContain("(../../old-notes.md)");
  expect(await kit.read(next + ".md")).toContain("![Chart](../assets/");
  expect(await kit.read(top + "/already-fixed.md")).toContain("(old-notes/plans/refunds.md#top)");
  expect(kinds(plan.body.steps)).toEqual(["create Edited", "move Plans"]);
  expect((await apply(null, plan.body.approval)).body.failed).toBeNull();
  expect(kit.fake.pages.get("201")?.parentId).toBe("204");
  expect(kit.fake.pages.get("202")?.parentId).toBe("201");
  expect((await review(null)).body.steps).toEqual([]);
});

it("repairs links in the chosen folder only and never reverses links an agent has already fixed", async () => {
  await kit.start();
  const target = plans + "/returns.md";
  await kit.edit(payouts, "payout text", "[Refunds](refunds.md#top) and [Fixed](returns.md)");
  await kit.edit(other, "old text", "[Outside](plans/refunds.md)");
  await rename(join(kit.root, refunds), join(kit.root, target));
  const plan = await review(plans);
  expect(plan.status, plan.body.error).toBe(200);
  expect(await kit.read(payouts)).toContain("[Refunds](returns.md#top) and [Fixed](returns.md)");
  expect(await kit.read(other)).toContain("[Outside](plans/refunds.md)");
  expect(kinds(plan.body.steps)).toEqual(["update Payouts"]);
  expect(kit.writes()).toBe(0);
  expect((await review(plans)).status).toBe(200);
  expect(await kit.read(other)).toContain("[Outside](plans/refunds.md)");
  expect((await review(null)).status).toBe(200);
  expect(await kit.read(other)).toContain("[Outside](plans/returns.md)");
  expect(kit.writes()).toBe(0);
});

it("repairs links into a partially synced branch on the next whole-space sync after a remote move", async () => {
  kit.fake.pages.get("204")!.body.content.push({
    type: "paragraph",
    content: [{ type: "text", text: "Refunds", marks: [{ type: "link", attrs: { href: `https://${SITE}/wiki/spaces/7/pages/202` } }] }],
  });
  await kit.start();
  const original = await kit.read(other);
  expect(original).toContain("(plans/refunds.md)");
  kit.fake.pages.get("202")!.parentId = "203";
  const partial = await review(plans);
  expect(partial.status, partial.body.error).toBe(200);
  expect(await kit.read(other)).toBe(original);
  await kit.sync();
  expect(await kit.read(other)).toContain("(plans/payouts/refunds.md)");
  expect((await review(null)).body.steps).toEqual([]);
  expect(kit.writes()).toBe(0);
});

it("leaves a reference alone if another document now has the old name", async () => {
  await kit.start();
  await kit.edit(other, "old text", "[Outside](plans/refunds.md)");
  await rename(join(kit.root, refunds), join(kit.root, plans + "/returns.md"));
  expect((await review(plans)).status).toBe(200);
  await kit.put(refunds, "# New policy\n");
  await kit.sync();
  expect(await kit.read(other)).toContain("[Outside](plans/refunds.md)");
});

it("refuses to widen an approval or reuse it after the file or personal space changed", async () => {
  await kit.start();
  await kit.edit(refunds, "refund text", "edited");
  const { body: plan } = await review(plans);
  expect(plan.steps).toHaveLength(1);
  expect((await apply(null, plan.approval)).body.code).toBe("plan-changed");
  await kit.edit(refunds, "edited", "later");
  expect((await apply(plans, plan.approval)).body.code).toBe("plan-changed");
  const current = await review(null);
  kit.fake.settings.personalSpace = "8";
  expect((await apply(null, current.body.approval)).body.code).toBe("wrong-space");
  expect((await review(null)).body.code).toBe("wrong-space");
  expect(kit.writes()).toBe(0);
});

it("offers a separate page review when a scoped pull found edits on both sides", async () => {
  await kit.start();
  await kit.edit(refunds, "refund text", "mine");
  kit.editPage("202", "theirs");
  const { body } = await review(plans);
  expect(body.steps).toMatchObject([{ action: "blocked", path: refunds, reviewPageId: "202" }]);
  expect((await apply(plans, body.approval)).body.done).toEqual([]);
  expect(kit.writes()).toBe(0);
});

it("does not silently settle a page moved on both sides", async () => {
  await kit.start();
  await rename(join(kit.root, refunds), join(kit.root, top + "/refunds.md"));
  kit.movePage("202", "204");
  const answer = await review(null);
  expect(kinds(answer.body.steps)).toEqual(["blocked Refunds"]);
  expect(answer.body.steps[0]).not.toHaveProperty("reviewPageId");
  expect((await kit.view()).conflicts[0]?.isMoved).toBe(true);
  expect(kit.writes()).toBe(0);
});
