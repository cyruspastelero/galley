import { rename, symlink } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { htmlToAdf } from "../src/confluence/adf.js";
import { PageLinks } from "../src/confluence/links.js";
import { DocStore } from "../src/server/store.js";
import { type Kit, openKit, SITE } from "./mirror-kit.js";

let kit: Kit;
const prefix = "/api/confluence/";
const mirrorPath = "confluence/overview/plans/refunds.md";
const file = "refunds.md";
const page = (path: string) => kit.ask<{ source?: { key: string; pageId: string }; page: unknown }>("GET", prefix + "page?path=" + encodeURIComponent(path));
const review = (path: string, mode: string, sourceKey?: string) =>
  kit.ask<{ approval: string; before: string; after: string }>("GET", prefix + "compare?" + new URLSearchParams({ path, mode, ...(sourceKey ? { sourceKey } : {}) }));
const request = async (path: string, mode = "update") => {
  const sourceKey = (await page(path)).body.source?.key;
  const baseHash = (await (await DocStore.open(kit.root)).read(path)).hash;
  const compared = await review(path, mode, sourceKey);
  expect(compared.body, compared.body.error).toHaveProperty("approval");
  return { path, sourceKey, baseHash, pictures: {}, comparison: compared.body.approval };
};
const importPage = async (id = "202") => {
  const result = await kit.ask("POST", prefix + "import", { page: "https://" + SITE + "/wiki/spaces/7/pages/" + id });
  expect(result.status, result.body.error).toBe(200);
};
const copy = async (path = mirrorPath) => {
  const result = await kit.ask<{ path: string }>("POST", "/api/mirror/copy", { path });
  expect(result.status, result.body.error).toBe(200);
  return result.body.path;
};
const post = (body: unknown) => kit.ask("POST", prefix + "original", body);
const plan = (path: string, sourceKey: string) =>
  kit.ask<{ approval: string; isNeeded: boolean; changeAuthor: boolean; blocked?: string }>("GET", prefix + "original/replace?" + new URLSearchParams({ path, sourceKey, changeAuthor: "true" }));

beforeAll(() => void htmlToAdf("<p>ready</p>"), 60_000);
beforeEach(async () => { kit = await openKit(); });
afterEach(() => kit.close());

it("identifies the exact original beside a mirror without exposing private account information or adding a push step", async () => {
  await kit.start();
  await importPage();
  const calls = kit.fake.requests.length;
  const info = await page(file);
  expect(info.body).toMatchObject({ page: null, source: {
    title: "Refunds", site: SITE, pageId: "202", spaceId: "7", version: 3, trail: ["7", "Overview", "Plans"],
    isReplacing: false, key: expect.any(String), isCurrent: true, url: expect.stringContaining("/202"),
  } });
  expect(JSON.stringify(info.body)).not.toContain("me-1");
  expect((await page(mirrorPath)).body.source).toBeUndefined();
  expect(kit.fake.requests).toHaveLength(calls);
  await kit.edit(file, "refund text", "new draft");
  expect((await page(file)).body.source).toMatchObject({ isCurrent: false });
  expect((await kit.plan()).steps).toEqual([]);
  expect(kit.writes()).toBe(0);
});

it("keeps source actions on older mirror pages without a saved block snapshot, even offline", async () => {
  kit.addPage("202", "Refunds", "", "201", [
    { type: "paragraph", content: [{ type: "text", text: "refund text" }] },
    { type: "extension", attrs: { extensionKey: "jira", extensionType: "com.atlassian" } },
  ]);
  await kit.start();
  const links = new PageLinks(kit.root);
  const { originals, ...legacy } = (await links.all())[mirrorPath]!;
  expect(originals).toBeTruthy();
  expect(legacy.lost).toContain("jira macro");
  await links.set(mirrorPath, legacy);
  const calls = kit.fake.requests.length;
  const path = await copy();
  expect((await page(path)).body).toMatchObject({ source: { pageId: "202", title: "Refunds" }, page: null });
  expect(await kit.read(path)).toContain("{kept:");
  expect(kit.fake.requests).toHaveLength(calls);
  await kit.edit(path, "refund text", "new draft");
  const approved = await request(path);
  const sent = await post(approved);
  expect(sent.status, sent.body.error).toBe(200);
  expect(kit.bodyOf("202")).toContain("new draft");
  expect(kit.bodyOf("202")).toContain("jira");
  expect(kit.writes()).toBe(1);
});

it("compares live text and titles with the proposed page, then updates only the selected page", async () => {
  await kit.start();
  const path = await copy();
  await kit.put(path, "# Returns\n\nSend requests within **30 days**.\n");
  const body = await request(path);
  const shown = (await review(path, "update", body.sourceKey)).body;
  expect(shown).toMatchObject({
    beforeTitle: "Refunds", afterTitle: "Returns", before: "refund text", after: "Send requests within **30 days**.",
    version: 3, notes: expect.any(Array), approval: body.comparison,
  });
  expect(kit.writes()).toBe(0);
  const sent = await post(body);
  expect(sent.body, sent.body.error).toMatchObject({ created: false, title: "Returns" });
  expect(kit.fake.pages.get("202")).toMatchObject({ version: 4, title: "Returns", parentId: "201" });
  expect(kit.bodyOf("202")).toContain("30 days");
  expect(kit.writes()).toBe(1);
  expect((await page(path)).body.source).toMatchObject({ isCurrent: true, pageId: "202", version: 4, title: "Returns" });
  expect((await kit.plan()).steps).toEqual([]);
});

it("rechecks page identity, local edits and the reviewed version before a write", async () => {
  await importPage();
  await kit.edit(file, "refund text", "first edit");
  const accepted = await request(file);
  for (const change of [{ sourceKey: undefined }, { sourceKey: "forged" }, { pageId: "203" }, { site: SITE }, { parentId: "200" }, { comparison: undefined }]) {
    expect((await post({ ...accepted, ...change })).status).toBeGreaterThanOrEqual(400);
  }
  expect((await post(await request(file, "replace"))).body.code).toBe("plan-changed");
  kit.editPage("202", "a newer Confluence edit");
  expect((await post(accepted)).body.code).toBe("plan-changed");
  expect((await review(file, "update", accepted.sourceKey)).body.before).toBe("a newer Confluence edit");
  const current = await request(file);
  const conflict = await post(current);
  expect(conflict.body.code).toBe("edited-in-confluence");
  await kit.edit(file, "first edit", "another edit");
  expect((await post(current)).body.code).toBe("source-changed");
  expect(kit.writes()).toBe(0);
});

it("refuses a same-title substitute, an unlinked doc and a symlink with the same bytes", async () => {
  await importPage();
  await kit.edit(file, "refund text", "updated");
  const body = await request(file);
  await rename(join(kit.root, file), join(kit.root, "other.md"));
  await symlink(join(kit.root, "other.md"), join(kit.root, file));
  expect((await page(file)).body.source).toBeUndefined();
  expect((await post(body)).status).toBeGreaterThanOrEqual(400);
  expect((await post({ ...body, path: "other.md" })).status).toBeGreaterThanOrEqual(400);
  await rename(join(kit.root, "other.md"), join(kit.root, file));
  kit.deletePage("202");
  kit.addPage("222", "Refunds", "another page");
  expect((await post(body)).status).toBeGreaterThanOrEqual(400);
  expect(kit.writes()).toBe(0);
});

it("protects unsent work in the mirror and accepts only one writer for the page", async () => {
  await kit.start();
  const path = await copy();
  await kit.edit(path, "refund text", "updated");
  const body = await request(path);
  const release = await new PageLinks(kit.root).claimPage(SITE, "202");
  try {
    expect((await post(body)).body.code).toBe("busy");
  } finally {
    await release!();
  }
  await kit.edit(mirrorPath, "refund text", "keep these changes");
  expect((await post(body)).status).toBe(409);
  expect(await kit.read(mirrorPath)).toContain("keep these changes");
  expect(kit.writes()).toBe(0);
});

it("replaces an original in the personal space and retargets both views without duplicating the page", async () => {
  kit.fake.pages.get("201")!.authorId = "former-author";
  await kit.start();
  const path = await copy("confluence/overview/plans.md");
  await kit.edit(path, "all plans", "new plans");
  const { sourceKey, comparison } = await request(path, "replace");
  const { body: preview } = await plan(path, sourceKey!);
  expect(preview, preview.error).toMatchObject({ approval: expect.any(String), changeAuthor: true });
  expect(kit.writes()).toBe(0);
  const body = { path, sourceKey, comparison, approval: preview.approval, anyway: !preview.isNeeded, changeAuthor: true, pictures: {} };
  const replaced = await kit.ask("POST", prefix + "original/replace", body);
  expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);
  const next = kit.byTitle("Plans")!;
  expect(next.authorId).toBe("me-1");
  expect(kit.fake.trash.has("201")).toBe(true);
  expect(kit.fake.pages.get("202")?.parentId).toBe(next.id);
  expect(kit.bodyOf(next.id)).toContain("new plans");
  expect((await page(path)).body.source).toMatchObject({ pageId: next.id, isReplacing: false, isCurrent: true });
  expect((await kit.plan()).steps).toEqual([]);
}, 60_000);

it("checks the same comparison on ordinary updates and rejects a remote edit made after review", async () => {
  await kit.start();
  await kit.edit(mirrorPath, "refund text", "new text");
  const body = await request(mirrorPath);
  expect(body.sourceKey).toBeUndefined();
  kit.editPage("202", "another person's work");
  expect((await kit.ask("POST", prefix + "publish", body)).body.code).toBe("plan-changed");
  expect(kit.writes()).toBe(0);
});

it("updates a shared-space import explicitly but keeps replacement and bulk sync out of it", async () => {
  await kit.start();
  kit.addPage("500", "Team", "team page");
  kit.fake.pages.get("500")!.spaceId = "99";
  await importPage("500");
  await kit.edit("team.md", "team page", "new team page");
  const body = await request("team.md");
  expect((await kit.plan()).steps).toEqual([]);
  const preview = await plan(body.path, body.sourceKey!);
  expect(preview.body.blocked).toBeTruthy();
  const updated = await post(body);
  expect(updated.status, updated.body.error).toBe(200);
  expect(kit.writes()).toBe(1);
  expect(kit.bodyOf("500")).toContain("new team page");
});

it("rejects a switched account even after the server has cached the site for an import", async () => {
  await importPage();
  await kit.edit(file, "refund text", "new terms");
  const body = await request(file);
  kit.fake.settings.accountId = "second-account";
  expect((await post(body)).body.code).toBe("wrong-account");
  expect((await review(file, "update", body.sourceKey)).body.code).toBe("wrong-account");
  expect((await plan(file, body.sourceKey!)).body.code).toBe("wrong-account");
  expect(kit.writes()).toBe(0);
});

it("prevents an older tab from bypassing source safeguards when there is no mirror", async () => {
  await importPage();
  await kit.edit(file, "refund text", "different text");
  const { baseHash } = await request(file);
  expect((await review(file, "update")).body.code).toBe("source-changed");
  for (const endpoint of ["replace", "replace/cancel"]) {
    expect((await kit.ask("GET", prefix + endpoint + "?path=" + file)).body.code).toBe("source-changed");
    expect((await kit.ask("POST", prefix + endpoint, { path: file, approval: "old-review" })).body.code).toBe("source-changed");
  }
  kit.deletePage("202");
  expect((await kit.ask("POST", prefix + "publish", { path: file, baseHash, spaceId: "7" })).body.code).toBe("source-changed");
  expect(kit.writes()).toBe(0);
});

it("does not reuse a comparison after a local picture changes without a Markdown edit", async () => {
  await importPage();
  await kit.put(file, "# Refunds\n\n![Graph](plot.png)\n");
  await kit.put("plot.png", "first picture");
  const body = await request(file);
  await kit.put("plot.png", "updated picture");
  expect((await post(body)).body.code).toBe("source-changed");
  expect(kit.writes()).toBe(0);
});

it("rejects invalid drawing maps or confirmation flags before trying an original action", async () => {
  await importPage();
  const body = await request(file);
  for (const pictures of [[], { "01": "iVBORw0KGgo=" }, { "1.5": "iVBORw0KGgo=" }]) {
    expect((await post({ ...body, pictures })).status).toBe(400);
  }
  const replace = await replaceBody(file);
  expect((await kit.ask("POST", prefix + "original/replace", { ...replace, changeAuthor: "true" })).status).toBe(400);
  expect(kit.writes()).toBe(0);
});

it("shows the current version again after a conflict and accepts consent only for that comparison", async () => {
  await kit.start();
  await importPage();
  await kit.edit(file, "refund text", "revised terms");
  kit.editPage("202", "current policy");
  const body = await request(file);
  const first = await kit.ask<{ approval: string }>("POST", prefix + "original", body);
  expect(first.body.code).toBe("edited-in-confluence");
  expect(kit.writes()).toBe(0);
  const sent = await post({ ...body, overwrite: first.body.approval });
  expect(sent.status, sent.body.error).toBe(200);
  expect(kit.bodyOf("202")).toContain("revised terms");
  expect(kit.writes()).toBe(1);
  expect((await post({ ...body, overwrite: first.body.approval })).status).toBe(409);
  expect(kit.writes()).toBe(1);
});

async function replaceBody(path: string) {
  const { sourceKey, comparison } = await request(path, "replace");
  const { body } = await plan(path, sourceKey!);
  expect(body.blocked, body.error).toBe("");
  return { path, sourceKey: sourceKey!, comparison, approval: body.approval, anyway: !body.isNeeded, changeAuthor: body.changeAuthor, pictures: {} };
}

it("cancels an interrupted replacement only after checking that the unfinished copy is still ours", async () => {
  await kit.start();
  const path = await copy();
  const body = await replaceBody(path);
  const replace = prefix + "original/replace";
  const next = String(100 + kit.fake.pages.size);
  kit.fake.failures.set("/wiki/api/v2/pages/" + next, 500);
  const result = await kit.ask("POST", replace, body);
  expect(result.body, result.body.error).toMatchObject({ isFinished: false });
  kit.fake.failures.clear();
  const { source } = (await page(path)).body;
  expect(source).toMatchObject({ isReplacing: true, key: body.sourceKey });
  const cancel = replace + "/cancel";
  const query = { path, sourceKey: body.sourceKey };
  const drop = await kit.ask<{ approval: string }>("GET", cancel + "?" + new URLSearchParams(query));
  expect(drop.status, drop.body.error).toBe(200);
  const removed = await kit.ask("POST", cancel, { ...query, approval: drop.body.approval });
  expect(removed.body, removed.body.error).toMatchObject({ isCancelled: true });
  expect((await page(path)).body.source).toMatchObject({ pageId: "202", isReplacing: false });
  expect(kit.fake.pages.has("202")).toBe(true);
  expect(kit.fake.pages.has(next)).toBe(false);
});

it("compares the verified copy and resumes after the original has already gone to the trash", async () => {
  await kit.start();
  const path = await copy();
  const body = await replaceBody(path);
  const endpoint = prefix + "original/replace";
  const next = String(100 + kit.fake.pages.size);
  kit.fake.hooks.push({ method: "DELETE", path: /pages\/202$/, change: () => { kit.fake.failures.set("/wiki/api/v2/pages/" + next, 500); } });
  const interrupted = await kit.ask("POST", endpoint, body);
  expect(interrupted.body, interrupted.body.error).toMatchObject({ isFinished: false });
  kit.fake.failures.clear();
  expect(kit.fake.trash.has("202")).toBe(true);
  const preview = await review(path, "replace", body.sourceKey);
  expect(preview.body, preview.body.error).toMatchObject({ before: "refund text", after: "refund text", notes: [expect.stringMatching(/original is no longer available/)] });
  const finished = await kit.ask("POST", endpoint, await replaceBody(path));
  expect(finished.body, finished.body.error).toMatchObject({ isFinished: true });
  expect(kit.byTitle("Refunds")!.id).toBe(next);
  expect((await page(path)).body.source).toMatchObject({ pageId: next, isReplacing: false });
  expect(kit.fake.requests.filter(({ method }) => method === "DELETE")).toHaveLength(1);
}, 60_000);
