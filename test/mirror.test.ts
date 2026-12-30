import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { htmlToAdf } from "../src/confluence/adf.js";
import { PageLinks } from "../src/confluence/links.js";
import { kinds, type Kit, openKit, SITE } from "./mirror-kit.js";

let kit: Kit;
beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);
beforeEach(async () => void (kit = await openKit()));
afterEach(() => kit.close());
const remove = (path: string) => rm(join(kit.root, path));

describe("copying the space the first time", () => {
  it("puts every page in a folder of its own, in Confluence's order", async () => {
    kit.fake.pages.get("203")!.position = 1;
    kit.fake.pages.get("202")!.position = 2;
    const view = await kit.start();
    expect(view).toMatchObject({ folder: "confluence", site: SITE, spaceName: "7", spaceUrl: `https://${SITE}/wiki/spaces/7`, isSynced: true, isRunning: false, error: null, errorCode: null, changes: [], conflicts: [] });
    expect(view.lastSyncedAt).not.toBeNull();
    expect(view.order).toEqual(["confluence/overview.md", "confluence/overview/old-notes.md", "confluence/overview/plans.md", "confluence/overview/plans/payouts.md", "confluence/overview/plans/refunds.md"]);
    expect(await kit.read("confluence/overview/plans/refunds.md")).toContain("refund text");
    expect((await kit.plan()).steps).toEqual([]);
    expect(kit.writes()).toBe(0);
  });

  it("says that there is none before that", async () => {
    expect((await kit.ask("GET", "/api/mirror")).body).toEqual({ mirror: null });
  });

  it("uses another name when the folder already has docs", async () => {
    await kit.put("confluence/mine.md", "# Mine\n");
    expect((await kit.start()).folder).toBe("confluence-2");
    expect(await kit.read("confluence/mine.md")).toBe("# Mine\n");
  });

  it("moves pages that are here already, with their edits and moves, instead of copying them again", async () => {
    await kit.ask("POST", "/api/confluence/import", { page: null });
    await kit.edit("overview/plans/refunds.md", "refund text", "my refund text");
    await kit.ask("POST", "/api/rename", { from: "overview/old-notes.md", to: "overview/plans/old-notes.md" });
    await kit.put("local.md", "# Local\n\n[plans](overview/plans.md)\n");
    const { changes } = await kit.start();
    expect(kinds(changes).sort()).toEqual(["edited Refunds", "moved Old notes"]);
    expect(await kit.docs()).toEqual(["confluence/overview.md", "confluence/overview/plans.md", "confluence/overview/plans/old-notes.md", "confluence/overview/plans/payouts.md", "confluence/overview/plans/refunds.md", "local.md"]);
    expect(await kit.read("confluence/overview/plans/refunds.md")).toContain("my refund text");
    expect(await kit.read("local.md")).toContain("(confluence/overview/plans.md)");
    expect(kinds((await kit.plan()).steps)).toEqual(["move Old notes", "update Refunds"]);
  });

  it("puts a part of the space that was imported by itself where it belongs", async () => {
    await kit.ask("POST", "/api/confluence/import", { page: `https://${SITE}/wiki/spaces/7/pages/201` });
    expect((await kit.start()).changes).toEqual([]);
    expect(await kit.docs()).toHaveLength(5);
    expect(await kit.read("confluence/overview/plans/refunds.md")).toContain("refund text");
  });

  it("does not make a second one when it is asked twice at once", async () => {
    const views = await Promise.all([kit.start(), kit.start()]);
    expect(views.map(({ folder }) => folder)).toEqual(["confluence", "confluence"]);
    expect(await kit.docs()).toHaveLength(5);
  });

  it("brings everything back when the whole folder was deleted", async () => {
    await kit.start();
    await rm(join(kit.root, "confluence"), { recursive: true });
    expect(await kit.view()).toMatchObject({ errorCode: "missing", changes: [] });
    expect((await kit.ask("POST", "/api/mirror/sync", {})).status).toBe(404);
    expect((await kit.start()).changes).toEqual([]);
    expect(await kit.docs()).toHaveLength(5);
  });
});

describe("folders in Confluence", () => {
  beforeEach(() => {
    kit.fake.folders.set("300", { title: "Team Stuff", parentId: "200" });
    kit.fake.folders.set("301", { title: "Nothing yet", parentId: "200" });
    kit.addPage("302", "Rota", "rota text", "300");
  });

  it("are folders here, with their title, also when they are empty", async () => {
    const view = await kit.start();
    expect(view.folders).toEqual({ "confluence/overview/team-stuff": "Team Stuff", "confluence/overview/nothing-yet": "Nothing yet" });
    expect(view.order).toContain("confluence/overview/team-stuff/rota.md");
    expect(view.order).toContain("confluence/overview/nothing-yet/");
    expect(view.changes).toEqual([]);
  });

  it("get new docs from a push, right in them", async () => {
    await kit.start();
    await kit.put("confluence/overview/team-stuff/fees.md", "# Fees\n\nx\n");
    expect((await kit.plan()).steps).toMatchObject([{ action: "create", detail: "the folder Team Stuff" }]);
    expect((await kit.push()).failed).toBeNull();
    expect(kit.byTitle("Fees")?.parentId).toBe("300");
    expect(await kit.docs()).toContain("confluence/overview/team-stuff/fees.md");
    expect((await kit.view()).changes).toEqual([]);
  });

  it("take every doc along when they move, new ones too, and keep their name here when they are renamed", async () => {
    await kit.start();
    await kit.put("confluence/overview/team-stuff/new.md", "# New\n");
    await kit.edit("confluence/overview/team-stuff/rota.md", "rota text", "my rota");
    kit.fake.folders.set("300", { title: "People", parentId: "201" });
    const view = await kit.sync();
    expect(view.folders["confluence/overview/plans/team-stuff"]).toBe("People");
    expect(await kit.read("confluence/overview/plans/team-stuff/new.md")).toBe("# New\n");
    expect(await kit.read("confluence/overview/plans/team-stuff/rota.md")).toContain("my rota");
    expect(kinds(view.changes).sort()).toEqual(["edited Rota", "new New"]);
  });

  it("do not get mixed up with a page of the same name", async () => {
    kit.fake.folders.set("303", { title: "Plans", parentId: "200" });
    kit.addPage("304", "In the folder", "x", "303");
    expect((await kit.start()).changes).toEqual([]);
    const docs = await kit.docs();
    expect(docs).toHaveLength(7);
    expect(docs.filter((path) => path.endsWith("in-the-folder.md"))).toHaveLength(1);
    expect((await kit.plan()).steps).toEqual([]);
  });

  it("cannot take a page that was moved here, and the plan says who can", async () => {
    await kit.start();
    await kit.ask("POST", "/api/rename", { from: "confluence/overview/old-notes.md", to: "confluence/overview/team-stuff/old-notes.md" });
    expect((await kit.plan()).steps).toMatchObject([{ action: "blocked", title: "Old notes", detail: expect.stringContaining("Team Stuff") }]);
  });

  it("hold pages that are under a whiteboard as well", async () => {
    kit.fake.folders.set("305", { title: "Board", parentId: "200", type: "whiteboard" });
    kit.addPage("306", "Sticky", "x", "305");
    expect((await kit.start()).order).toContain("confluence/overview/board/sticky.md");
  });
});

describe("bringing changes from Confluence", () => {
  beforeEach(() => kit.start());

  it("asks for one list and nothing else when nothing changed", async () => {
    const before = kit.fake.requests.length;
    await kit.sync();
    expect(kit.fake.requests.slice(before).map(({ path }) => path)).toEqual(["/wiki/api/v2/spaces/7", "/wiki/api/v2/spaces/7/pages", "/wiki/api/v2/pages/200/descendants"]);
  });

  it("updates a page, adds a new one, and reads only those two", async () => {
    kit.editPage("202", "newer text");
    kit.addPage("300", "Fees", "fee text", "201");
    const before = kit.fake.requests.length;
    expect((await kit.sync()).changes).toEqual([]);
    expect(await kit.read("confluence/overview/plans/refunds.md")).toContain("newer text");
    expect(await kit.read("confluence/overview/plans/fees.md")).toContain("fee text");
    expect(kit.fake.requests.slice(before).filter(({ path }) => /pages\/\d+$/.test(path))).toHaveLength(2);
  });

  it("changes the title of a renamed page, and keeps the file name", async () => {
    kit.editPage("202", "refund text", "Money back");
    await kit.sync();
    expect(await kit.read("confluence/overview/plans/refunds.md")).toContain("# Money back");
  });

  it("follows a page that moved, with the pages under it, and keeps links working", async () => {
    await kit.edit("confluence/overview/old-notes.md", "old text", "see [r](plans/refunds.md)");
    kit.movePage("201", "204");
    const view = await kit.sync();
    expect(await kit.docs()).toContain("confluence/overview/old-notes/plans/refunds.md");
    expect(await kit.read("confluence/overview/old-notes.md")).toContain("(old-notes/plans/refunds.md)");
    expect(kinds(view.changes)).toEqual(["edited Old notes"]);
    expect(kinds((await kit.plan()).steps)).toEqual(["update Old notes"]);
  });

  it("follows pages that swapped places", async () => {
    kit.movePage("202", "200");
    kit.movePage("201", "202");
    expect((await kit.sync()).changes).toEqual([]);
    expect(await kit.docs()).toEqual(["confluence/overview.md", "confluence/overview/old-notes.md", "confluence/overview/refunds.md", "confluence/overview/refunds/plans.md", "confluence/overview/refunds/plans/payouts.md"]);
  });

  it("gives two pages with the same file name a file each", async () => {
    kit.addPage("300", "Refunds!", "other", "201");
    kit.addPage("301", "Refunds?", "third", "201");
    await kit.sync();
    expect(await kit.read("confluence/overview/plans/refunds.md")).toContain("refund text");
    expect(await kit.read("confluence/overview/plans/refunds-300.md")).toContain("other");
    expect(await kit.read("confluence/overview/plans/refunds-301.md")).toContain("third");
  });

  it("puts the doc of a deleted page in the trash once the reader says so", async () => {
    kit.deletePage("204");
    expect((await kit.sync()).changes).toEqual([]);
    expect(await kit.docs()).toContain("confluence/overview/old-notes.md");
    await kit.resolve("confluence/overview/old-notes.md");
    expect(await kit.docs()).not.toContain("confluence/overview/old-notes.md");
    expect((await kit.trashed()).join()).toContain("old text");
    expect((await kit.plan()).steps).toEqual([]);
  });

  it("remembers the blocks of pages that were copied by an older Galley", async () => {
    const links = new PageLinks(join(kit.root, "confluence"));
    const path = "overview/plans/refunds.md";
    const { originals: _, ...old } = (await links.all())[path]!;
    await links.remove(path);
    await links.set(path, old);
    await kit.sync();
    const link = (await links.all())[path]!;
    expect((await links.originals(link))?.blocks).toHaveLength(1);
    const before = kit.fake.requests.length;
    expect((await kit.sync()).changes).toEqual([]);
    expect(kit.fake.requests.length - before).toBe(3);
  });

  it("does not add that memory to a doc with edits, which would replace them", async () => {
    const links = new PageLinks(join(kit.root, "confluence"));
    const path = "overview/plans/refunds.md";
    const { originals: _, ...old } = (await links.all())[path]!;
    await links.remove(path);
    await links.set(path, old);
    await kit.edit(`confluence/${path}`, "refund text", "mine");
    await kit.sync();
    expect(await kit.read(`confluence/${path}`)).toContain("mine");
  });
});

describe("pictures in a copy of the space", () => {
  const path = "confluence/overview/plans.md";
  beforeEach(() => {
    kit.fake.attachments.set("201", ["chart.png"]);
    kit.fake.pages.get("201")!.body.content.push({
      type: "mediaSingle",
      content: [{ type: "media", attrs: { type: "file", id: "file-chart.png", collection: "contentId-201", alt: "Chart" } }],
    });
  });

  it("retries a failed download on the next sync without a page edit", async () => {
    kit.fake.failures.set("/media/file", 500);
    await kit.start();
    expect(await kit.read(path)).toContain("{kept:Chart}");
    kit.fake.failures.clear();
    await kit.sync();
    expect(await kit.read(path)).toContain("![Chart](assets/");
    const before = kit.fake.requests.length;
    await kit.sync();
    expect(kit.fake.requests.slice(before).some(({ path }) => path === "/media/file")).toBe(false);
  });

  it("shows a local picture change, keeps it through a conflict, and can restore the remote picture", async () => {
    await kit.start();
    const imagePath = async () => "confluence/overview/" + /!\[Chart\]\((assets\/[^)]+)\)/.exec(await kit.read(path))![1];
    const local = await imagePath();
    await kit.put(local, "local image");
    expect((await kit.view()).changes).toContainEqual({ path, title: "Plans", kind: "edited" });
    const page = kit.fake.pages.get("201")!;
    page.version += 1;
    page.body.content[0]!.content![0]!.text = "edited elsewhere";
    expect((await kit.sync()).conflicts).toMatchObject([{ path }]);
    expect(await kit.read(local)).toBe("local image");
    expect((await kit.resolve(path)).conflicts).toEqual([]);
    expect(await kit.read(path)).toContain("edited elsewhere");
    expect(await kit.read(await imagePath())).toBe("picture bytes");
    expect(await kit.read(local)).toBe("local image");
  });
});

describe("changes made here", () => {
  beforeEach(() => kit.start());

  it("wait for a push, and a sync does not undo them", async () => {
    await kit.edit("confluence/overview/plans/refunds.md", "refund text", "mine");
    await kit.ask("POST", "/api/rename", { from: "confluence/overview/plans/payouts.md", to: "confluence/overview/payouts.md" });
    await kit.ask("POST", "/api/trash", { path: "confluence/overview/old-notes.md" });
    await kit.put("confluence/overview/plans/fees.md", "# Fees\n\nx\n");
    const { changes } = await kit.sync();
    expect(changes.map(({ kind, path }) => `${kind} ${path}`).sort()).toEqual(["deleted confluence/overview/old-notes.md", "edited confluence/overview/plans/refunds.md", "moved confluence/overview/payouts.md", "new confluence/overview/plans/fees.md"]);
    const { steps } = await kit.plan();
    expect(kinds(steps)).toEqual(["create Fees", "move Payouts", "update Refunds", "delete Old notes"]);
    expect(steps.every(({ path }) => path.startsWith("confluence/overview/"))).toBe(true);
    const { done, failed } = await kit.push();
    expect(failed).toBeNull();
    expect(done).toEqual(steps);
    expect(kit.fake.pages.get("203")?.parentId).toBe("200");
    expect(kit.fake.pages.has("204")).toBe(false);
    expect(await kit.view()).toMatchObject({ changes: [], conflicts: [] });
    expect((await kit.sync()).changes).toEqual([]);
    expect(await kit.docs()).toHaveLength(5);
  });

  it("are recognised when a file was moved without Galley", async () => {
    await rename(join(kit.root, "confluence/overview/plans/refunds.md"), join(kit.root, "confluence/overview/refunds.md"));
    expect(kinds((await kit.view()).changes)).toEqual(["moved Refunds"]);
    kit.editPage("202", "newer");
    expect(kinds((await kit.sync()).changes)).toEqual(["moved Refunds"]);
    expect(await kit.read("confluence/overview/refunds.md")).toContain("newer");
  });

  it("do not move back when Confluence still lists the old place right after a push", async () => {
    await kit.ask("POST", "/api/rename", { from: "confluence/overview/plans/payouts.md", to: "confluence/overview/payouts.md" });
    const { approval } = await kit.plan();
    // The page is listed under its old parent once more, the first time the space is read after the move.
    kit.fake.hooks.push({ method: "PUT", path: /203\/move/, change: () => kit.fake.hooks.push({ method: "GET", path: /spaces\/7\/pages$/, change: () => kit.movePage("203", "201") }) });
    await kit.ask("POST", "/api/confluence/push", { approval, pictures: {} });
    expect(await kit.docs()).toContain("confluence/overview/payouts.md");
    kit.movePage("203", "200");
    expect((await kit.sync()).changes).toEqual([]);
    expect(await kit.docs()).toContain("confluence/overview/payouts.md");
  });

  it("put a doc at the top under the home page, where Confluence shows it", async () => {
    await kit.put("confluence/top.md", "# Top\n\nx\n");
    await kit.push();
    expect(kit.byTitle("Top")?.parentId).toBe("200");
    expect(await kit.docs()).toContain("confluence/overview/top.md");
    expect((await kit.view()).changes).toEqual([]);
  });

  it("include a page that is updated by itself, but not a new one", async () => {
    await kit.edit("confluence/overview/plans/refunds.md", "refund text", "mine");
    await kit.put("confluence/overview/fees.md", "# Fees\n");
    const publish = async (path: string) => {
      const { hash } = (await kit.ask<{ hash: string }>("GET", `/api/doc?path=${path}`)).body;
      return kit.ask("POST", "/api/confluence/publish", { path, baseHash: hash });
    };
    expect((await publish("confluence/overview/plans/refunds.md")).status).toBe(200);
    expect(kit.bodyOf("202")).toContain("mine");
    expect(await publish("confluence/overview/fees.md")).toMatchObject({ status: 409, body: { code: "new-page" } });
    expect(kit.byTitle("Fees")).toBeUndefined();
    expect(kinds((await kit.view()).changes)).toEqual(["new Fees"]);
  });
});

describe("between My docs and the copy", () => {
  beforeEach(() => kit.start());

  it("adds a doc with the docs and pictures under it, also while unsynced", async () => {
    await kit.setSynced(false);
    await kit.put("plan.md", "# Plan\n\n![Chart](pictures/chart.png)\n\n[part](plan/part.md)\n");
    await kit.put("plan/part.md", "# Part\n");
    await kit.put("pictures/chart.png", "picture");
    const { body } = await kit.ask("POST", "/api/mirror/add", { path: "plan.md", under: "confluence/overview/plans.md" });
    expect(body).toEqual({ path: "confluence/overview/plans/plan.md" });
    const markdown = await kit.read("confluence/overview/plans/plan.md");
    expect(markdown).toMatch(/!\[Chart\]\(assets\/chart-\w{8}\.png\)/);
    expect(markdown).toContain("(plan/part.md)");
    expect(await kit.docs()).toContain("confluence/overview/plans/plan/part.md");
    expect(kinds((await kit.view()).changes).sort()).toEqual(["new Part", "new Plan"]);
    expect(await kit.read("pictures/chart.png")).toBe("picture");
  });

  it("adds a doc to a folder of Confluence, or to the top", async () => {
    kit.fake.folders.set("300", { title: "Stuff", parentId: "200" });
    await kit.sync();
    await kit.put("a.md", "# A\n");
    await kit.put("b.md", "# B\n");
    expect((await kit.ask("POST", "/api/mirror/add", { path: "a.md", under: "confluence/overview/stuff" })).body).toEqual({ path: "confluence/overview/stuff/a.md" });
    expect((await kit.ask("POST", "/api/mirror/add", { path: "b.md", under: null })).body).toEqual({ path: "confluence/overview/b.md" });
  });

  it("keeps the original in My docs if the selected folder vanished or now belongs to another ID", async () => {
    await kit.put("private.md", "# Private notes\n");
    const add = () => kit.ask("POST", "/api/mirror/add", {
      path: "private.md", under: "confluence/overview/stuff", underId: "300",
    });
    expect(await add()).toMatchObject({ status: 409 });
    kit.fake.folders.set("301", { title: "Stuff", parentId: "200" });
    await kit.sync();
    expect(await add()).toMatchObject({ status: 409 });
    expect(await kit.read("private.md")).toBe("# Private notes\n");
    expect((await kit.view()).changes).toEqual([]);
    expect(kit.writes()).toBe(0);
  });

  it("checks the selected page ID before moving a local document under it", async () => {
    await kit.put("private.md", "# Private notes\n");
    const add = (underId: unknown) => kit.ask("POST", "/api/mirror/add", {
      path: "private.md", under: "confluence/overview.md", underId,
    });
    expect(await add(200)).toMatchObject({ status: 400 });
    expect(await add("206")).toMatchObject({ status: 409 });
    expect(await kit.read("private.md")).toBe("# Private notes\n");
    expect(await add("200")).toMatchObject({ status: 200, body: { path: "confluence/overview/private.md" } });
  });

  it("copies a page to My docs without its link to Confluence, also while unsynced", async () => {
    await kit.setSynced(false);
    const { body } = await kit.ask("POST", "/api/mirror/copy", { path: "confluence/overview/plans/refunds.md" });
    expect(body).toEqual({ path: "refunds.md", leftOut: 0 });
    expect((await kit.ask("GET", "/api/confluence/page?path=refunds.md")).body).toMatchObject({ page: null });
    expect((await kit.view()).changes).toEqual([]);
  });

  it("keeps Confluence-only blocks available for a round trip from My docs", async () => {
    kit.addPage("300", "Board", "", "200", [
      { type: "paragraph", content: [{ type: "text", text: "x" }] },
      { type: "extension", attrs: { extensionKey: "jira", extensionType: "a" } },
    ]);
    await kit.sync();
    expect(await kit.read("confluence/overview/board.md")).toContain("{kept:");
    expect((await kit.ask("POST", "/api/mirror/copy", { path: "confluence/overview/board.md" })).body).toEqual({ path: "board.md", leftOut: 0 });
    expect(await kit.read("board.md")).toContain("{kept:");
    const sources = new PageLinks(kit.root, "sources");
    const original = await sources.originals((await sources.all())["board.md"]!);
    expect(original?.blocks.flatMap(({ nodes }) => nodes)).toContainEqual({ type: "extension", attrs: { extensionKey: "jira", extensionType: "a" } });
  });

  it("refuses to move a page out, which would look like deleting it", async () => {
    const { status } = await kit.ask("POST", "/api/rename", { from: "confluence/overview/plans.md", to: "plans.md" });
    expect(status).toBe(400);
    expect(await kit.docs()).toHaveLength(5);
  });

  it("does not take the copy along when a doc of the same name moves", async () => {
    await kit.put("confluence.md", "# About\n");
    expect((await kit.ask("POST", "/api/rename", { from: "confluence.md", to: "about.md" })).status).toBe(400);
    expect(await kit.docs()).toContain("confluence/overview.md");
  });

  it("brings other pages in as plain docs, even one called Confluence", async () => {
    for (const [id, title, parentId] of [["500", "Confluence", ""], ["501", "Child", "500"]] as const) {
      kit.addPage(id, title, `${title} text`, parentId);
      kit.fake.pages.get(id)!.spaceId = "99";
    }
    const { status, body } = await kit.ask<{ pages: { path: string }[] }>("POST", "/api/confluence/import", { page: `https://${SITE}/wiki/spaces/99/pages/500` });
    expect(status).toBe(200);
    expect(body.pages.map(({ path }) => path)).toEqual(["confluence-500.md", "confluence-500/child.md"]);
    expect((await kit.ask("GET", "/api/confluence/page?path=confluence-500.md")).body).toMatchObject({ page: null });
    expect((await kit.view()).changes).toEqual([]);
    expect(await kit.ask("POST", "/api/confluence/import", { page: null })).toMatchObject({ status: 409, body: { code: "mirrored" } });
  });
});

it("tells the open app when something happened", async () => {
  const response = await fetch(`${kit.server().url}/api/events?key=${new URL(kit.server().link).hash.slice("#key=".length)}`);
  const reader = response.body!.getReader();
  await kit.start();
  let text = "";
  while (!text.includes('{"type":"mirror","path":""}')) text += new TextDecoder().decode((await reader.read()).value);
  await reader.cancel();
});

it("keeps a folder with only pictures", async () => {
  await mkdir(join(kit.root, "confluence"));
  await kit.put("confluence/a.png", "x");
  expect((await kit.start()).folder).toBe("confluence");
  await remove("confluence/a.png");
});
