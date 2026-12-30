import { spawn } from "node:child_process";
import { readFile, realpath, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { htmlToAdf } from "../src/confluence/adf.js";
import { PageLinks } from "../src/confluence/links.js";
import { Mirror } from "../src/confluence/mirror.js";
import { type MirrorRecord, Mirrors } from "../src/confluence/mirrors.js";
import { MirrorRoutes } from "../src/server/mirror-routes.js";
import { DocStore } from "../src/server/store.js";
import { hashText } from "../src/core/parse.js";
import { connectAs, kinds, type Kit, openKit, SITE } from "./mirror-kit.js";

let kit: Kit;
beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);
beforeEach(async () => void (kit = await openKit()));
afterEach(() => kit.close());

const REFUNDS = "confluence/overview/plans/refunds.md";
const PAYOUTS = "confluence/overview/plans/payouts.md";
const NOTES = "confluence/overview/old-notes.md";
const PAGES = "/wiki/api/v2/spaces/7/pages";
const post = (path: string, body: object = {}) => kit.ask("POST", path, body);
const publish = async (path: string) => {
  const { hash } = (await kit.ask<{ hash: string }>("GET", `/api/doc?path=${path}`)).body;
  return post("/api/confluence/publish", { path, baseHash: hash });
};
const mirrorLinks = () => new PageLinks(join(kit.root, "confluence"));
const record = async (): Promise<MirrorRecord> => (await new Mirrors().of(kit.root))!;

describe("an answer that is not the whole truth never deletes a doc", () => {
  beforeEach(() => kit.start());
  const nothingChanged = async (code: string): Promise<void> => {
    const answer = await post("/api/mirror/sync");
    expect(answer.status).not.toBe(200);
    expect(await kit.docs()).toHaveLength(5);
    expect(await kit.trashed()).toEqual([]);
    expect(await kit.view()).toMatchObject({ errorCode: code, error: expect.any(String), changes: [], conflicts: [], isRunning: false });
  };

  it.each([0, 401, 403, 404, 429, 500])("when the list of pages fails with %i", async (status) => {
    kit.deletePage("204");
    kit.fake.failures.set(PAGES, status);
    await nothingChanged(status === 401 ? "not-connected" : "confluence");
    kit.fake.failures.clear();
    expect(await kit.sync()).toMatchObject({ error: null, errorCode: null, conflicts: [{ path: NOTES, isGone: true }] });
  });

  it("when only the first part of a long list arrives", async () => {
    kit.fake.settings.listSize = 2;
    kit.fake.failures.set(`${PAGES}?cursor`, 500);
    await nothingChanged("confluence");
  });

  it("when the list is empty", async () => {
    for (const page of kit.fake.pages.values()) page.spaceId = "8";
    await nothingChanged("confluence");
  });

  it("when asking about one missing page fails", async () => {
    kit.deletePage("204");
    kit.deletePage("203");
    kit.fake.failures.set("/wiki/api/v2/pages/203", 500);
    await nothingChanged("confluence");
  });

  it("when another account is connected", async () => {
    kit.fake.settings.accountId = "someone-else";
    kit.fake.pages.clear();
    await kit.reopen(); // A running Galley goes on with the login it has.
    await nothingChanged("wrong-account");
  });

  it("when another site is connected", async () => {
    connectAs("other.atlassian.net");
    kit.fake.pages.clear();
    await kit.reopen();
    await nothingChanged("wrong-site");
  });

  it("when Confluence cannot find a page, which also happens when it is hidden. That is a conflict", async () => {
    kit.fake.pages.delete("204");
    const { conflicts, changes } = await kit.sync();
    expect(conflicts).toEqual([{ path: NOTES, title: "Old notes", reason: expect.stringContaining("cannot find"), isMoved: false, isGone: true }]);
    expect(changes).toEqual([]);
    expect(await kit.docs()).toHaveLength(5);
    await kit.resolve(NOTES);
    expect(await kit.docs()).toHaveLength(4);
    expect((await kit.trashed()).join()).toContain("old text");
  });

  it("reads every part of a long list", async () => {
    kit.fake.settings.listSize = 2;
    expect((await kit.sync()).changes).toEqual([]);
    expect(await kit.docs()).toHaveLength(5);
  });
});

describe("pages that left the space", () => {
  beforeEach(() => kit.start());

  it.each(["archived", "moved to another space"])("go to the trash here when they were %s", async (what) => {
    const page = kit.fake.pages.get("204")!;
    if (what === "archived") page.status = "archived";
    else page.spaceId = "99";
    await kit.sync();
    expect(await kit.docs()).not.toContain(NOTES);
    expect((await kit.trashed()).join()).toContain("old text");
    expect((await kit.plan()).steps).toEqual([]);
    expect(kit.fake.pages.has("204")).toBe(true);
  });

  it("come back when they are restored in Confluence", async () => {
    kit.deletePage("204");
    await kit.sync();
    kit.fake.pages.set("204", kit.fake.trash.get("204")!);
    expect((await kit.sync()).changes).toEqual([]);
    expect(await kit.read(NOTES)).toContain("old text");
  });

  it("are not deleted there when the doc was deleted here", async () => {
    await post("/api/trash", { path: NOTES });
    kit.fake.pages.get("204")!.spaceId = "99";
    expect((await kit.plan()).steps).toEqual([]);
    await kit.sync();
    expect((await kit.view()).changes).toEqual([]);
    expect((await kit.plan()).steps).toEqual([]);
  });

  it("stay when the doc has edits", async () => {
    await kit.edit(NOTES, "old text", "mine");
    kit.deletePage("204");
    expect((await kit.sync()).conflicts).toMatchObject([{ path: NOTES, reason: expect.stringContaining("deleted") }]);
    expect(await kit.read(NOTES)).toContain("mine");
  });

  it("do not take edited docs under them along", async () => {
    await kit.edit(REFUNDS, "refund text", "mine");
    kit.deletePage("201");
    const { conflicts, changes } = await kit.sync();
    expect(conflicts).toMatchObject([{ title: "Plans", isGone: true }]);
    expect(kinds(changes)).toEqual(["edited Refunds"]);
    await kit.resolve("confluence/overview/plans.md");
    expect(await kit.docs()).toEqual(["confluence/overview.md", NOTES, "confluence/overview/payouts.md", "confluence/overview/refunds.md"]);
    expect(await kit.read("confluence/overview/refunds.md")).toContain("mine");
    expect(kinds((await kit.plan()).steps)).toEqual(["update Refunds"]);
  });
});

describe("a doc that changed on both sides", () => {
  beforeEach(() => kit.start());
  const conflict = async () => {
    await kit.edit(REFUNDS, "refund text", "mine");
    kit.editPage("202", "theirs");
    return kit.sync();
  };

  it("keeps the text here, and is listed", async () => {
    const { conflicts, changes } = await conflict();
    expect(conflicts).toEqual([{ path: REFUNDS, title: "Refunds", reason: "It changed both here and in Confluence.", isMoved: false }]);
    expect(changes).toEqual([]);
    expect(await kit.read(REFUNDS)).toContain("mine");
    expect((await kit.sync()).conflicts).toHaveLength(1);
  });

  it("is not sent over the newer page", async () => {
    await conflict();
    await kit.push();
    expect(kit.bodyOf("202")).toContain("theirs");
    expect((await publish(REFUNDS)).status).toBe(409);
    expect(kit.bodyOf("202")).toContain("theirs");
  });

  it("takes Confluence's text when asked, with mine in the trash and the memory of the new version", async () => {
    await conflict();
    expect(await kit.resolve(REFUNDS)).toMatchObject({ conflicts: [], changes: [] });
    expect(await kit.read(REFUNDS)).toContain("theirs");
    expect((await kit.trashed()).join()).toContain("mine");
    const links = mirrorLinks();
    const link = (await links.all())["overview/plans/refunds.md"]!;
    expect(link.version).toBe(4);
    expect(JSON.stringify((await links.originals(link))?.blocks)).toContain("theirs");
    expect((await kit.plan()).steps).toEqual([]);
  });

  it("keeps the text here when Confluence's cannot be read", async () => {
    await conflict();
    kit.fake.failures.set("/wiki/api/v2/pages/202", 500);
    expect((await post("/api/mirror/resolve", { path: REFUNDS })).status).toBe(502);
    expect(await kit.read(REFUNDS)).toContain("mine");
  });

  it("keeps my text if the page leaves my personal space while resolving a conflict", async () => {
    await conflict();
    const page = { method: "GET", path: /pages\/202$/ };
    kit.fake.hooks.push(
      { ...page, change: () => { /* The status check still sees my personal page. */ } },
      { ...page, change: () => { kit.fake.pages.get("202")!.spaceId = "99"; } },
    );
    const answer = await post("/api/mirror/resolve", { path: REFUNDS });
    expect(await kit.read(REFUNDS)).toContain("mine");
    expect(answer.status).toBe(409);
    expect(kit.writes()).toBe(0);
  });

  it("is only replaced when it is in a conflict", async () => {
    await kit.edit(REFUNDS, "refund text", "mine");
    await kit.sync();
    expect(await post("/api/mirror/resolve", { path: REFUNDS })).toMatchObject({ status: 409, body: { code: "no-conflict" } });
    expect(await kit.read(REFUNDS)).toContain("mine");
  });

  it("stays where I put it when both sides moved it, until I take Confluence's place", async () => {
    await post("/api/rename", { from: REFUNDS, to: "confluence/overview/refunds.md" });
    kit.movePage("202", "204");
    expect((await kit.sync()).conflicts).toMatchObject([{ path: "confluence/overview/refunds.md", reason: expect.stringContaining("moved both") }]);
    expect((await kit.sync()).conflicts).toHaveLength(1);
    expect(await kit.resolve("confluence/overview/refunds.md")).toMatchObject({ conflicts: [], changes: [] });
    expect(await kit.docs()).toContain("confluence/overview/old-notes/refunds.md");
  });

  it("is no conflict when both sides moved it to the same place", async () => {
    await post("/api/rename", { from: REFUNDS, to: "confluence/overview/refunds.md" });
    kit.movePage("202", "200");
    expect(await kit.sync()).toMatchObject({ conflicts: [], changes: [] });
  });

  it("is not deleted in Confluence when it was deleted here and changed there, and can come back", async () => {
    await post("/api/trash", { path: NOTES });
    kit.editPage("204", "important news");
    expect((await kit.sync()).conflicts).toMatchObject([{ path: NOTES, reason: expect.stringContaining("deleted it here") }]);
    await kit.push();
    expect(kit.fake.pages.has("204")).toBe(true);
    await kit.resolve(NOTES);
    expect(await kit.read(NOTES)).toContain("important news");
    expect((await kit.view()).conflicts).toEqual([]);
  });
});

describe("text saved while a sync runs", () => {
  beforeEach(() => kit.start());

  it("is kept when its page is being read", async () => {
    kit.editPage("202", "theirs");
    const before = await kit.read(REFUNDS);
    let saved: Promise<void> | undefined;
    kit.fake.hooks.push({ method: "GET", path: /pages\/202$/, change: () => void (saved = writeFile(join(kit.root, REFUNDS), before.replace("refund text", "typed just now"))) });
    const { conflicts } = await kit.sync();
    await saved;
    expect(await kit.read(REFUNDS)).toContain("typed just now");
    expect(conflicts.map(({ path }) => path)).toEqual([REFUNDS]);
  });

  it("is kept when its page is gone", async () => {
    kit.deletePage("204");
    const before = await kit.read(NOTES);
    let saved: Promise<void> | undefined;
    kit.fake.hooks.push({ method: "GET", path: /pages\/204$/, change: () => void (saved = writeFile(join(kit.root, NOTES), before.replace("old text", "typed just now"))) });
    await kit.sync();
    await saved;
    expect(await kit.read(NOTES)).toContain("typed just now");
  });
});

describe("one at a time", () => {
  beforeEach(() => kit.start());
  const claimAs = async (pid: number): Promise<void> => new Mirrors().update(kit.root, { running: { id: "other", pid, startedAt: Date.now(), isSync: true } });

  it("waits for another Galley that is syncing", async () => {
    await claimAs(process.ppid);
    expect((await kit.view()).isRunning).toBe(true);
    kit.editPage("202", "newer");
    const syncing = kit.sync();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await kit.read(REFUNDS)).toContain("refund text");
    await new Mirrors().update(kit.root, { running: null });
    await syncing;
    expect(await kit.read(REFUNDS)).toContain("newer");
  });

  it("goes on after a Galley that crashed", async () => {
    const child = spawn(process.execPath, ["-e", ""]);
    await new Promise((resolve) => child.on("exit", resolve));
    await claimAs(child.pid!);
    expect((await kit.view()).isRunning).toBe(false);
    expect((await kit.sync()).error).toBeNull();
  });

  it("does one sync for two that are asked for together", async () => {
    const before = kit.fake.requests.length;
    await Promise.all([kit.sync(), kit.sync()]);
    expect(kit.fake.requests.slice(before).filter(({ path }) => path === PAGES)).toHaveLength(1);
  });

  it("finishes a sync before a push starts", async () => {
    await kit.edit(REFUNDS, "refund text", "mine");
    kit.editPage("203", "newer");
    const { approval } = await kit.plan();
    const [, pushed] = await Promise.all([kit.sync(), post("/api/confluence/push", { approval, pictures: {} })]);
    expect(pushed.status).toBe(200);
    expect(kit.bodyOf("202")).toContain("mine");
    expect(await kit.read(PAYOUTS)).toContain("newer");
    expect((await kit.view()).changes).toEqual([]);
  });
});

describe("with syncing off", () => {
  beforeEach(async () => {
    await kit.start();
    await kit.setSynced(false);
  });

  it("nothing goes up or comes down, and docs can still be edited", async () => {
    await kit.edit(REFUNDS, "refund text", "mine");
    kit.editPage("203", "newer");
    const requests = kit.writes();
    const answers = [await post("/api/mirror/sync"), await publish(REFUNDS), await kit.ask("GET", "/api/confluence/push"), await post("/api/confluence/push", { approval: "x", pictures: {} }), await post("/api/mirror/resolve", { path: REFUNDS }), await post("/api/mirror/start")];
    for (const answer of answers) expect(answer).toMatchObject({ status: 409, body: { code: "unsynced" } });
    expect(kit.writes()).toBe(requests);
    expect(await kit.read(PAYOUTS)).toContain("payout text");
    expect(await kit.view()).toMatchObject({ isSynced: false, error: null, changes: [{ kind: "edited", path: REFUNDS }] });
  });

  it("a sync that was waiting for its turn does not start any more", async () => {
    await kit.setSynced(true);
    kit.editPage("203", "newer");
    await new Mirrors().update(kit.root, { running: { id: "other", pid: process.ppid, startedAt: Date.now(), isSync: false } });
    const waiting = post("/api/mirror/sync");
    await new Promise((resolve) => setTimeout(resolve, 300));
    await new Mirrors().update(kit.root, { isSynced: false, running: null });
    expect(await waiting).toMatchObject({ status: 409, body: { code: "unsynced" } });
    expect(await kit.read(PAYOUTS)).toContain("payout text");
  });

  it("turning it on brings the changes first", async () => {
    kit.editPage("203", "newer");
    expect((await kit.setSynced(true)).isSynced).toBe(true);
    expect(await kit.read(PAYOUTS)).toContain("newer");
  });
});

describe("a doc outside the copy never reaches Confluence", () => {
  beforeEach(async () => {
    await kit.start();
    await kit.put("secret.md", "# Secret\n\nx\n");
    await kit.put("team/secret.md", "# Secret 2\n\nx\n");
  });
  const refused = async (answer: { status: number; body: { code?: string } }, code = "local-only"): Promise<void> => {
    expect(answer).toMatchObject({ status: 409, body: { code } });
    expect(kit.writes()).toBe(0);
  };

  it("when it is published", async () => refused(await publish("secret.md")));

  it("when everything is pushed", async () => {
    expect((await kit.plan()).steps).toEqual([]);
  });

  it("when a page link was made for it by hand", async () => {
    const link = (await mirrorLinks().all())["overview/plans/refunds.md"]!;
    await new PageLinks(kit.root).set("secret.md", link);
    await refused(await publish("secret.md"));
  });

  it("when Galley is open on a folder inside", async () => {
    await kit.reopen(join(kit.root, "team"));
    await refused(await publish("secret.md"));
    await refused(await kit.ask("GET", "/api/confluence/push"));
  });

  it("when Galley is open on a folder around it", async () => {
    const link = (await mirrorLinks().all())["overview/plans/refunds.md"]!;
    await kit.reopen(await realpath(join(kit.root, "..")));
    const path = `${kit.root.split("/").at(-1)}/secret.md`;
    await new PageLinks(await realpath(join(kit.root, ".."))).set(path, link);
    await refused(await publish(path));
    await new PageLinks(await realpath(join(kit.root, ".."))).remove(path);
  });

  it("when a link in the copy leads to it", async () => {
    await unlink(join(kit.root, REFUNDS));
    await symlink(join(kit.root, "secret.md"), join(kit.root, REFUNDS));
    const answer = await post("/api/confluence/publish", { path: REFUNDS, baseHash: hashText(await kit.read("secret.md")) });
    expect(answer.status).not.toBe(200);
    await kit.push();
    expect([...kit.fake.pages.values()].some(({ body }) => JSON.stringify(body).includes("Secret"))).toBe(false);
    expect(kit.byTitle("Secret")).toBeUndefined();
    expect(kit.fake.pages.has("202")).toBe(true);
  });

  it("when a link outside leads into the copy", async () => {
    await symlink(join(kit.root, REFUNDS), join(kit.root, "link.md"));
    const answer = await post("/api/confluence/publish", { path: "link.md", baseHash: hashText(await kit.read(REFUNDS)) });
    expect(answer).toMatchObject({ status: 409, body: { code: "local-only" } });
    expect(kit.writes()).toBe(0);
  });

  it("and a doc in the copy cannot reach a page of another space", async () => {
    kit.addPage("900", "Team page", "team text");
    kit.fake.pages.get("900")!.spaceId = "99";
    const links = mirrorLinks();
    const { originals: _, ...link } = (await links.all())["overview/plans/refunds.md"]!;
    for (const spaceId of ["7", "99"]) {
      await links.set("overview/plans/refunds.md", { ...link, pageId: "900", spaceId });
      await kit.edit(REFUNDS, "refund", "my refund");
      expect((await publish(REFUNDS)).status).toBe(409);
      await kit.push();
      expect(kit.bodyOf("900")).toContain("team text");
      expect(kit.fake.pages.has("900")).toBe(true);
    }
  });
});

describe("when the settings of the copy are damaged", () => {
  beforeEach(async () => {
    await kit.start();
    const text = await readFile(kit.settingsFile, "utf8");
    await writeFile(kit.settingsFile, text.slice(0, -40));
  });

  it("says so, and still shows which folder it was", async () => {
    expect(await kit.view()).toMatchObject({ folder: "confluence", site: SITE, isSynced: false, errorCode: "damaged", error: expect.stringContaining("mirrors.json") });
    expect((await kit.ask("GET", "/api/state")).status).toBe(200);
  });

  it("sends and brings nothing", async () => {
    await kit.put("secret.md", "# Secret\n");
    const answers = [await publish("secret.md"), await publish(REFUNDS), await kit.ask("GET", "/api/confluence/push"), await post("/api/mirror/sync"), await post("/api/mirror/start"), await post("/api/confluence/import", { page: null })];
    for (const answer of answers) expect(answer).toMatchObject({ status: 409, body: { code: "damaged" } });
    expect(kit.writes()).toBe(0);
  });

  it("still lets me rename and trash docs", async () => {
    await kit.put("a.md", "# A\n");
    expect((await post("/api/rename", { from: "a.md", to: "b.md" })).status).toBe(200);
    expect((await post("/api/trash", { path: "b.md" })).status).toBe(200);
  });
});

describe("without a connection", () => {
  it("says so for everything that needs one", async () => {
    connectAs("");
    expect(await post("/api/mirror/start")).toMatchObject({ body: { code: "not-connected" } });
    connectAs(SITE);
    await kit.start();
    await kit.setSynced(false);
    connectAs("");
    await kit.reopen();
    expect(await post("/api/mirror/synced", { isSynced: true })).toMatchObject({ body: { code: "not-connected" } });
    expect((await post("/api/mirror/synced", { isSynced: false })).status).toBe(200);
    expect(await post("/api/mirror/sync")).toMatchObject({ body: { code: "not-connected" } });
    expect(await post("/api/mirror/resolve", { path: REFUNDS })).toMatchObject({ body: { code: "not-connected" } });
  });
});

describe("the timer", () => {
  const listed = () => kit.fake.requests.filter(({ path }) => path === PAGES).length;
  const until = async (isDone: () => boolean | Promise<boolean>): Promise<void> => {
    for (let tries = 0; !(await isDone()); tries += 1) {
      if (tries > 200) throw new Error("It did not happen.");
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };

  it("does not run unless it is asked to", async () => {
    await kit.start();
    const before = listed();
    await kit.reopen();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(listed()).toBe(before);
  });

  it("syncs at the start and again later, and stops when Galley closes", async () => {
    await kit.start();
    kit.editPage("202", "newer");
    const before = listed();
    await kit.reopen(kit.root, { syncEveryMs: 100 });
    await until(() => listed() >= before + 2);
    expect(await kit.read(REFUNDS)).toContain("newer");
    await kit.reopen();
    const after = listed();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(listed()).toBe(after);
    expect((await record()).running).toBeNull();
  });

  it("asks nothing without a copy, or with syncing off", async () => {
    await kit.reopen(kit.root, { syncEveryMs: 50 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(kit.fake.requests).toEqual([]);
    await kit.start();
    await kit.setSynced(false);
    const before = kit.fake.requests.length;
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(kit.fake.requests).toHaveLength(before);
  });

  it("shows why it could not sync, and recovers", async () => {
    await kit.start();
    connectAs("");
    await kit.reopen(kit.root, { syncEveryMs: 50 });
    await until(async () => (await kit.view()).errorCode === "not-connected");
    connectAs(SITE);
    await until(async () => (await kit.view()).errorCode === null);
  });
});

it("trashes a doc only while it has the text that was checked", async () => {
  await kit.put("a.md", "# A\n");
  const store = await DocStore.open(kit.root);
  await expect(store.trash("a.md", "another-hash")).rejects.toMatchObject({ code: "conflict" });
  expect(await kit.read("a.md")).toBe("# A\n");
});

it("refuses a second copy in a folder inside or around the first", async () => {
  await kit.start();
  await kit.put("team/a.md", "# A\n");
  await kit.reopen(join(kit.root, "team"));
  expect(await post("/api/mirror/start")).toMatchObject({ status: 409, body: { code: "nested" } });
});

it("lets the process end by itself while the timer runs", async () => {
  const holding = () => process.getActiveResourcesInfo().filter((name) => name === "Timeout").length;
  const before = holding();
  const routes = new MirrorRoutes(new Mirror(await DocStore.open(kit.root)), () => Promise.reject(new Error("Not asked.")));
  routes.schedule(60_000);
  expect(holding()).toBeLessThanOrEqual(before);
  await routes.close();
});
