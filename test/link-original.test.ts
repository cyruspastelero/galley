import { symlink } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { htmlToAdf } from "../src/confluence/adf.js";
import { ConfluenceClient } from "../src/confluence/client.js";
import { PageLinks } from "../src/confluence/links.js";
import { Publisher } from "../src/confluence/publish.js";
import { Replacer } from "../src/confluence/replace.js";
import { DocStore } from "../src/server/store.js";
import { type Kit, openKit, SITE } from "./mirror-kit.js";

let kit: Kit;
const prefix = "/api/confluence/";
const path = "drafts/plan.md";
const markdown = "# Refunds\n\nLocal changes only.\n";
const url = "https://" + SITE + "/wiki/spaces/7/pages/202/Refunds";
const mirrorPath = "confluence/overview/plans/refunds.md";

interface Preview {
  site: string;
  pageId: string;
  spaceId: string;
  url: string;
  title: string;
  trail: string[];
  version: number;
  approval: string;
}

const details = async (file = path) => ({ path: file, baseHash: (await (await DocStore.open(kit.root)).read(file)).hash, url });
const link = (body: unknown) => kit.ask<Preview>("POST", prefix + "original/link", body);
const info = (file = path) => kit.ask<{ source?: { key: string; pageId: string }; page: unknown }>("GET", prefix + "page?path=" + encodeURIComponent(file));
const preview = async (file = path) => {
  const params = await details(file);
  const response = await link(params);
  expect(response.status, response.body.error).toBe(200);
  return { ...params, approval: response.body.approval };
};

beforeAll(() => void htmlToAdf("<p>ready</p>"), 60_000);
beforeEach(async () => {
  kit = await openKit();
  await kit.put(path, markdown);
});
afterEach(() => kit.close());

it("shows the exact page before linking a saved My docs copy without moving it or writing to Confluence", async () => {
  await kit.start();
  const files = await kit.docs();
  const params = await details();
  const checked = await link(params);
  expect(checked.status, checked.body.error).toBe(200);
  expect(checked.body).toEqual({
    site: SITE, pageId: "202", spaceId: "7", title: "Refunds", trail: ["7", "Overview", "Plans"],
    version: 3, url: expect.stringContaining("/202"), approval: expect.any(String),
  });
  expect(JSON.stringify(checked.body)).not.toContain("me-1");
  expect((await info()).body.source).toBeUndefined();
  const answer = await link({ ...params, approval: checked.body.approval });
  expect(answer.status, answer.body.error).toBe(200);
  await kit.reopen();
  expect((await info()).body).toMatchObject({ page: null, source: { title: "Refunds", pageId: "202", isCurrent: false } });
  expect((await info(mirrorPath)).body.source).toBeUndefined();
  expect(await kit.read(path)).toBe(markdown);
  expect(await kit.docs()).toEqual(files);
  expect((await kit.plan()).steps).toEqual([]);
  expect(kit.writes()).toBe(0);
});

async function compare(mode = "update", file = path) {
  const sourceKey = (await info(file)).body.source?.key;
  expect(sourceKey).toBeTruthy();
  const query = new URLSearchParams({ path: file, sourceKey: sourceKey!, mode });
  const review = await kit.ask<{ approval: string; before: string; after: string; notes: string[] }>("GET", prefix + "compare?" + query);
  expect(review.status, review.body.error).toBe(200);
  const { baseHash } = await details(file);
  const update = { path: file, baseHash, sourceKey, pictures: {}, comparison: review.body.approval };
  return { review: review.body, update };
}

it("reviews edits on the linked copy and sends them only to the confirmed page", async () => {
  await kit.start();
  expect((await link(await preview())).status).toBe(200);
  const { review, update } = await compare();
  expect(review).toMatchObject({ before: "refund text", after: "Local changes only." });
  expect((await kit.ask("POST", prefix + "publish", update)).body.code).toBe("source-changed");
  expect(kit.writes()).toBe(0);
  const sent = await kit.ask("POST", prefix + "original", update);
  expect(sent.status, sent.body.error).toBe(200);
  expect(kit.bodyOf("202")).toContain("Local changes only.");
  expect(kit.writes()).toBe(1);
  expect((await info()).body.source).toMatchObject({ pageId: "202", isCurrent: true });
  expect((await kit.plan()).steps).toEqual([]);
});

it("offers replacement through the normal personal-space review after linking a draft", async () => {
  await kit.start();
  expect((await link(await preview())).status).toBe(200);
  const { update } = await compare("replace");
  const query = new URLSearchParams({ path, sourceKey: update.sourceKey!, changeAuthor: "true" });
  const plan = await kit.ask<{ approval: string; isNeeded: boolean; blocked: string }>("GET", prefix + "original/replace?" + query);
  expect(plan.status, plan.body.error).toBe(200);
  expect(plan.body.blocked).toBeFalsy();
  expect(kit.writes()).toBe(0);
  const result = await kit.ask("POST", prefix + "original/replace", {
    path, pictures: {}, comparison: update.comparison, sourceKey: update.sourceKey, approval: plan.body.approval,
    changeAuthor: true, anyway: !plan.body.isNeeded,
  });
  expect(result.status, result.body.error).toBe(200);
  const next = kit.byTitle("Refunds")!;
  expect(kit.fake.trash.has("202")).toBe(true);
  expect(kit.bodyOf(next.id)).toContain("Local changes only.");
  expect((await info()).body.source?.pageId).toBe(next.id);
});

it("keeps an old import tied to its page and retains the warning about newer edits there", async () => {
  const [imported] = await kit.importLegacy("202");
  const file = imported!.path;
  await kit.put(file, markdown);
  const links = new PageLinks(kit.root);
  const before = (await links.all())[file]!;
  kit.editPage("202", "newer edit");
  expect((await link({ ...await details(file), url: url.replace("202", "203") })).body.code).toBe("source-changed");
  expect((await link(await preview(file))).status).toBe(200);
  expect((await links.all())[file]).toMatchObject({ version: before.version, hash: before.hash, originals: before.originals });
  const { update, review } = await compare("update", file);
  expect(review.before).toBe("newer edit");
  expect((await kit.ask("POST", prefix + "original", update)).body.code).toBe("edited-in-confluence");
  expect(kit.writes()).toBe(0);
});

it("requires explicit loss approval for a macro the older draft never contained", async () => {
  kit.addPage("202", "Refunds", "", "201", [
    { type: "paragraph", content: [{ type: "text", text: "Local changes only." }] },
    { type: "extension", attrs: { extensionKey: "jira", extensionType: "com.atlassian" } },
  ]);
  expect((await link(await preview())).status).toBe(200);
  const { update } = await compare();
  const refusal = await kit.ask("POST", prefix + "original", update);
  expect(refusal.body).toMatchObject({ code: "would-lose-content", error: expect.stringContaining("jira macro") });
  expect(kit.writes()).toBe(0);
});

it("keeps manual links on the reviewed route even when a command tries ordinary publish or replacement", async () => {
  expect((await link(await preview())).status).toBe(200);
  const { client, person } = await ConfluenceClient.connect({ site: SITE, email: "reader@example.test", token: "fixture-only" });
  const store = await DocStore.open(kit.root);
  const links = new PageLinks(kit.root);
  const sender = new Publisher(client, person, SITE, store, links);
  const replace = new Replacer(client, person, SITE, store, links, sender);
  await expect(replace.plan(path, { canDraw: true, changeAuthor: true })).rejects.toMatchObject({ code: "source-changed" });
  await expect(sender.publish({
    path, baseHash: null, spaceId: null, pageId: null, parentId: null, pictures: new Map(), overwrite: null,
  })).rejects.toMatchObject({ code: "source-changed" });
  expect(kit.writes()).toBe(0);
});

it("refuses a different target, a different file, changed content or a different signed-in account after preview", async () => {
  const approval = await preview();
  const alias = "alias.md";
  await kit.put(alias, markdown);
  for (const other of [{ path: alias }, { url: url.replace("202", "203") }, { approval: "invalid" }, { baseHash: "wrong" }]) {
    expect((await link({ ...approval, ...other })).body.code).toBe("source-changed");
  }
  kit.fake.settings.accountId = "another-reader";
  expect((await link(approval)).body.code).toBe("source-changed");
  kit.fake.settings.accountId = "me-1";
  kit.editPage("202", "remote change");
  expect((await link(approval)).body.code).toBe("source-changed");
  const updated = await preview();
  await kit.put(path, "# Edited in between\n");
  expect((await link(updated)).body.code).toBe("source-changed");
  expect((await info()).body.source).toBeUndefined();
  expect((await info(alias)).body.source).toBeUndefined();
  expect(kit.writes()).toBe(0);
});

it("only accepts a full, unambiguous HTTPS page address and never visits an arbitrary host", async () => {
  const params = await details();
  const calls = kit.fake.requests.length;
  for (const bad of ["202", "https://" + SITE + "/wiki/spaces/7", url.replace("https:", "http:"), url.replace(SITE, "login@" + SITE),
    url.replace(SITE, SITE + ":8443"), url.replace(SITE, "example.org"), url + "?pageId=203", url + "?pageVersion=2",
    "https://" + SITE + "/wiki/pages/viewpage.action?pageId=202&pageId=203", "https://" + SITE + "/wiki/x/Short"]) {
    expect((await link({ ...params, url: bad })).status, bad).toBe(400);
  }
  for (const bad of [{ site: SITE }, { pageId: "202" }, { approval: true }, { baseHash: null }, { url: [url] }]) {
    expect((await link({ ...params, ...bad })).status).toBe(400);
  }
  expect(kit.fake.requests).toHaveLength(calls);
  const byId = "https://" + SITE + "/wiki/pages/viewpage.action?pageId=202";
  expect((await link({ ...params, url: byId })).body.pageId).toBe("202");
  expect((await info()).body.source).toBeUndefined();
});

it("does not bind an alias, a mirrored page or an archived target", async () => {
  await kit.start();
  await symlink(join(kit.root, path), join(kit.root, "alias.md"));
  for (const file of [mirrorPath, "alias.md"]) {
    expect((await link(await details(file))).body.code).toBe("source-changed");
  }
  kit.fake.pages.get("202")!.status = "archived";
  expect((await link(await details())).body.code).toBe("source-changed");
  expect((await info()).body.source).toBeUndefined();
  expect(kit.writes()).toBe(0);
});

it("respects both write locks and never overwrites a source, even if the first approval is replayed", async () => {
  const params = await preview();
  const links = new PageLinks(kit.root);
  for (const start of [() => links.claim(path), () => links.claimPage(SITE, "202")]) {
    const release = await start();
    try {
      expect((await link(params)).body.code).toBe("busy");
      expect((await info()).body.source).toBeUndefined();
    } finally {
      await release!();
    }
  }
  expect((await link(params)).status).toBe(200);
  expect((await link(params)).body.code).toBe("source-changed");
  expect((await link({ ...params, url: url.replace("202", "203") })).body.code).toBe("source-changed");
  expect((await info()).body.source?.pageId).toBe("202");
  expect(kit.writes()).toBe(0);
});
