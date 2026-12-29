import { rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { htmlToAdf } from "../src/confluence/adf.js";
import { PageLinks } from "../src/confluence/links.js";
import { DocStore } from "../src/server/store.js";
import { type Kit, openKit, SITE } from "./mirror-kit.js";

let kit: Kit;
let links: PageLinks;
const path = "draft.md";
const url = "https://" + SITE + "/wiki/spaces/7/pages/202/Refunds";
const draft = "# Refunds\n\nMy draft.\n";
const attach = async (markdown = draft) => {
  await kit.put(path, markdown);
  const baseHash = (await (await DocStore.open(kit.root)).read(path)).hash;
  const request = { path, url, baseHash };
  const endpoint = "/api/confluence/original/link";
  const { body: { approval } } = await kit.ask<{ approval: string }>("POST", endpoint, request);
  const result = await kit.ask("POST", endpoint, { ...request, approval });
  expect(result.status, result.body.error).toBe(200);
};

beforeAll(() => void htmlToAdf("<p>ready</p>"), 60_000);
beforeEach(async () => {
  kit = await openKit();
  links = new PageLinks(kit.root, "inclusive");
});
afterEach(() => kit.close());

it.each(["edited", "removed", "trashed"])("never changes the original in a standalone push when a manually linked file is %s", async (state) => {
  await attach();
  if (state === "removed") await unlink(join(kit.root, path));
  if (state === "trashed") expect((await kit.ask("POST", "/api/trash", { path })).status).toBe(200);
  const before = kit.fake.requests.length;
  const plan = await kit.plan();
  expect(plan.steps).toMatchObject([{ action: "blocked", path, detail: expect.stringContaining("My docs") }]);
  expect(plan.steps[0]?.reviewPageId).toBe(state === "edited" ? "202" : undefined);
  if (state === "edited") expect(kit.fake.requests.slice(before).some(({ path }) => path.includes("/pages/202"))).toBe(false);
  expect(await kit.push()).toMatchObject({ done: [], failed: null });
  expect(kit.writes()).toBe(0);
  expect(kit.bodyOf("202")).toContain("refund text");
});

it("blocks a shell move of an attached document without applying the guessed path or moving the page", async () => {
  await attach("# Refunds\n\nrefund text\n");
  await kit.ask("POST", "/api/confluence/import", { page: url.replace("202", "204") });
  await kit.put("old-notes/placeholder.txt", "");
  await rename(join(kit.root, path), join(kit.root, "old-notes/draft.md"));
  const { steps } = await kit.plan();
  expect(steps).toMatchObject([{ action: "blocked", path: "old-notes/draft.md" }]);
  expect(steps[0]).not.toHaveProperty("reviewPageId");
  expect((await kit.push()).done).toEqual([]);
  expect((await links.all())[path]?.pageId).toBe("202");
  expect(kit.fake.pages.get("202")?.parentId).toBe("201");
  expect(kit.writes()).toBe(0);
});

it("keeps the review requirement through reimport and a replacement handoff", async () => {
  await attach();
  expect((await kit.ask("POST", "/api/confluence/import", { page: url })).status).toBe(200);
  const link = (await links.all())[path]!;
  expect(link.source).toMatchObject({ reviewOnly: true, detached: false });
  const replacement = { from: "202", fromUrl: link.url, to: "900", temporary: "New copy", version: link.version, title: "Refunds" };
  const seen = (await links.swap(path, link, { ...link, replacement }))!;
  expect((await kit.plan()).steps[0]).not.toHaveProperty("reviewPageId");
  const source = { accountId: "me-1", title: "New title", trail: ["7"], detached: false };
  const transferred = await links.swap(path, seen, { ...link, source, pageId: "900", replacement });
  expect(transferred?.source).toMatchObject({ title: "New title", reviewOnly: true });
});

it("starts a mirror without adopting a manually linked My docs draft", async () => {
  await attach();
  await kit.start();
  expect(await kit.read(path)).toBe(draft);
  expect((await links.all())[path]?.source).toMatchObject({ reviewOnly: true, detached: true });
  expect(await kit.read("confluence/overview/plans/refunds.md")).toContain("refund text");
  expect((await kit.plan()).steps).toEqual([]);
  expect(kit.writes()).toBe(0);
});

it("keeps a folder with a manually linked draft out of a new mirror", async () => {
  await attach();
  const to = "confluence/draft.md";
  expect((await kit.ask("POST", "/api/rename", { from: path, to })).status).toBe(200);
  expect((await kit.start()).folder).toBe("confluence-2");
  expect(await kit.read(to)).toBe(draft);
  expect((await links.all())[to]?.source).toMatchObject({ reviewOnly: true, detached: true });
  expect(kit.writes()).toBe(0);
});

it("does not choose the manually linked page's shared space for other local drafts", async () => {
  kit.fake.pages.get("202")!.spaceId = "99";
  await attach();
  await kit.put("personal.md", "# Personal notes\n");
  const review = await kit.ask("GET", "/api/confluence/push");
  expect(review.body.code).toBe("needs-space");
  expect(kit.writes()).toBe(0);
});

it("still pushes unrelated ordinary imports from the same standalone folder", async () => {
  await attach();
  const other = "https://" + SITE + "/wiki/spaces/7/pages/203";
  expect((await kit.ask("POST", "/api/confluence/import", { page: other })).status).toBe(200);
  await kit.edit("payouts.md", "payout text", "new payouts");
  expect((await kit.push()).done).toMatchObject([{ path: "payouts.md", action: "update" }]);
  expect(kit.bodyOf("203")).toContain("new payouts");
  expect(kit.bodyOf("202")).toContain("refund text");
  expect(kit.writes()).toBe(1);
});
