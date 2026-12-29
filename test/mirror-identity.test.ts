import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { publish } from "../src/cli/confluence.js";
import { type AdfNode, htmlToAdf } from "../src/confluence/adf.js";
import { ConfluenceClient } from "../src/confluence/client.js";
import { importInto } from "../src/confluence/mirror.js";
import { DocStore } from "../src/server/store.js";
import { kinds, type Kit, openKit, SITE } from "./mirror-kit.js";

let kit: Kit;
beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);
beforeEach(async () => void (kit = await openKit()));
afterEach(() => kit.close());

const REFUNDS = "confluence/overview/plans/refunds.md";
const NOTES = "confluence/overview/old-notes.md";
const at = (path: string): string => join(kit.root, path);
const post = (path: string, body: object = {}) => kit.ask("POST", path, body);
const paragraph = (text: string): AdfNode => ({ type: "paragraph", content: [{ type: "text", text }] });
const MACRO: AdfNode = { type: "extension", attrs: { extensionType: "com.atlassian.confluence.macro.core", extensionKey: "jira", parameters: {} } };
const publishDoc = async (path: string, more: object = {}) => {
  const { hash } = (await kit.ask<{ hash: string }>("GET", `/api/doc?path=${encodeURIComponent(path)}`)).body;
  return kit.ask<{ approval?: string }>("POST", "/api/confluence/publish", { path, baseHash: hash, ...more });
};

describe("a page whose file was moved without Galley", () => {
  const MOVED = "confluence/overview/refunds.md";
  beforeEach(async () => {
    kit.addPage("202", "Refunds", "", "201", [MACRO, paragraph("alpha one"), paragraph("beta two")]);
    await kit.start();
    await rename(at(REFUNDS), at(MOVED));
  });

  it("keeps the parts nobody edited when it is published before a sync, from the app", async () => {
    expect(await publishDoc(MOVED)).toMatchObject({ status: 200 });
    expect(kit.bodyOf("202")).toContain('"extensionKey":"jira"');
    expect(kinds((await kit.view()).changes)).toEqual(["moved Refunds"]);
  });

  it("keeps them from the command line too", async () => {
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    await publish(at(MOVED), { space: undefined, parent: undefined, page: undefined, overwrite: undefined, site: undefined, isJson: true });
    expect(kit.bodyOf("202")).toContain('"extensionKey":"jira"');
  });

  it("asks first when only the title says which page it was", async () => {
    await kit.edit(MOVED, "beta two", "beta three");
    const first = await publishDoc(MOVED);
    expect(first).toMatchObject({ status: 409, body: { code: "would-lose-content", error: expect.stringContaining('replaces the page "Refunds"') } });
    expect(kit.writes()).toBe(0);
    expect(await publishDoc(MOVED, { overwrite: first.body.approval })).toMatchObject({ status: 200 });
    expect(kit.bodyOf("202")).toContain('"extensionKey":"jira"');
    expect(kit.bodyOf("202")).toContain("beta three");
  });
});

describe("a doc with the title of a page whose doc is gone", () => {
  beforeEach(async () => {
    kit.addPage("204", "Old notes", "", "200", [paragraph("We met on Monday to talk about the budget."), paragraph("Everybody agreed to wait until spring.")]);
    await kit.start();
  });
  const planned = async () => (await kit.plan()).steps;

  it("is a new page when it was added from My docs, whatever it says", async () => {
    const text = await kit.read(NOTES);
    await post("/api/trash", { path: NOTES });
    await kit.put("old-notes.md", text);
    await post("/api/mirror/add", { path: "old-notes.md", under: null });
    for (const again of [false, true]) {
      if (again) await kit.sync();
      expect(kinds((await kit.view()).changes)).toEqual(["new Old notes", "deleted Old notes"]);
      const steps = await planned();
      expect(kinds(steps)).toEqual(["delete Old notes", "blocked Old notes"]);
      expect(steps[1]).toMatchObject({ detail: expect.stringContaining("push again") });
    }
    await kit.push();
    expect(JSON.stringify(kit.fake.trash.get("204")?.body)).toContain("Monday");
    expect(kinds(await planned())).toEqual(["create Old notes"]);
    await kit.push();
    expect((await kit.view()).changes).toEqual([]);
    expect(kit.fake.trash.has("204")).toBe(true);
  });

  it("stays a new page when it moves inside the copy", async () => {
    await post("/api/trash", { path: NOTES });
    await kit.put("old-notes.md", "# Old notes\n\nWe met on Monday to talk about the budget.\n");
    await post("/api/rename", { from: "old-notes.md", to: "confluence/overview/plans/old-notes.md" });
    await post("/api/rename", { from: "confluence/overview/plans/old-notes.md", to: NOTES });
    expect(kinds((await kit.view()).changes)).toEqual(["new Old notes", "deleted Old notes"]);
  });

  it("is a new page when it has nothing in common with that page", async () => {
    await rm(at(NOTES));
    await kit.put(NOTES.replace("old-notes", "plans/draft"), "# Old notes\n\nA private draft about something completely different and new.\n");
    await kit.sync();
    expect(kinds((await kit.view()).changes)).toEqual(["new Old notes", "deleted Old notes"]);
    expect(kinds(await planned())).toEqual(["delete Old notes", "blocked Old notes"]);
  });

  it("takes the page over when it has much of its text, and the plan says so in words, also after a sync", async () => {
    await rm(at(NOTES));
    await kit.put("confluence/overview/plans/notes.md", "# Old notes\n\nWe met on Monday to talk about the budget.\n\nEverybody agreed to wait until autumn.\n");
    for (const again of [false, true]) {
      if (again) await kit.sync();
      const steps = await planned();
      expect(kinds(steps)).toEqual(["move Old notes", "update Old notes"]);
      expect(steps[1]!.notes.join()).toContain('replaces the page "Old notes"');
    }
    expect((await kit.push()).failed).toBeNull();
    expect(kit.bodyOf("204")).toContain("autumn");
    await kit.edit("confluence/overview/plans/notes.md", "autumn", "winter");
    expect((await planned())[0]!.notes).toEqual([]);
  });

  it("is recognised by its text in languages without spaces", async () => {
    kit.addPage("210", "會議", "", "200", [paragraph("我們在星期一開會討論預算。大家同意等到春天。")]);
    await kit.sync();
    await rm(at("confluence/overview/會議.md"));
    await kit.put("confluence/overview/plans/a.md", "# 會議\n\n我們在星期一開會討論預算。大家同意等到秋天。\n");
    expect(kinds(await planned())).toEqual(["move 會議", "update 會議"]);
  });
});

/** Most Macs and Windows take Plan.md and plan.md for one file. Linux has two, so there it is a doc gone and a new one. */
const ignoresCase = async (): Promise<boolean> => stat(kit.root.toUpperCase()).then(() => true, () => false);

describe("a file name in another spelling", () => {
  it("in other letter case is the same doc, with its edits", async () => {
    await kit.start();
    await kit.edit(REFUNDS, "refund text", "entirely rewritten words");
    await rename(at(REFUNDS), at(REFUNDS.replace("refunds", "Refunds")));
    await kit.sync();
    expect(await kit.docs()).toHaveLength(5);
    if (!(await ignoresCase())) {
      expect(await kit.read(REFUNDS.replace("refunds", "Refunds"))).toContain("entirely rewritten words");
      expect(kinds((await kit.plan()).steps)).toEqual(["delete Refunds", "blocked Refunds"]);
      expect(kit.bodyOf("202")).toContain("refund text");
      return;
    }
    expect(await kit.view()).toMatchObject({ conflicts: [], changes: [{ kind: "edited", path: REFUNDS.replace("refunds", "Refunds") }] });
    expect(kinds((await kit.push()).done)).toEqual(["update Refunds"]);
    expect(kit.bodyOf("202")).toContain("entirely rewritten words");
  });

  it("in a folder with other letter case keeps the docs in it", async () => {
    await kit.start();
    await rename(at("confluence/overview/plans"), at("confluence/overview/Plans"));
    await kit.sync();
    expect(await kit.docs()).toHaveLength(5);
    expect((await kit.plan()).steps.filter(({ action }) => action !== "move")).toEqual([]);
  });

  it("in other Unicode form is the same doc", async () => {
    kit.addPage("210", "Café", "coffee", "200");
    await kit.start();
    await rename(at("confluence/overview/café.md".normalize("NFC")), at("confluence/overview/café.md".normalize("NFD")));
    expect((await kit.sync()).changes).toEqual([]);
    expect(await kit.docs()).toHaveLength(6);
  });

  it("does not matter when a doc is published or trashed", async () => {
    await kit.start();
    await kit.edit(REFUNDS, "refund text", "mine");
    await rename(at(REFUNDS), at(REFUNDS.replace("refunds", "Refunds")));
    const answer = await publishDoc(REFUNDS.replace("refunds", "Refunds"));
    if (!(await ignoresCase())) {
      expect(answer).toMatchObject({ status: 409 });
      expect(kit.bodyOf("202")).toContain("refund text");
      return;
    }
    expect(answer).toMatchObject({ status: 200 });
    expect(kit.bodyOf("202")).toContain("mine");
  });

  it("before the first sync does not make a second copy", async () => {
    await post("/api/confluence/import", { page: null });
    await rename(at("overview/plans/refunds.md"), at("overview/plans/Refunds.md"));
    await rename(at("overview/old-notes.md"), at("overview/plans/old-notes.md"));
    const { changes } = await kit.start();
    expect(kinds(changes)).toEqual(["moved Old notes"]);
    expect(await kit.docs()).toHaveLength(5);
  });
});

it("importing from the folder above leaves the docs of a copy alone", async () => {
  await kit.start();
  await kit.setSynced(false);
  kit.editPage("201", "changed in Confluence");
  kit.addPage("205", "Fees", "fees", "201");
  const { client, person } = await ConfluenceClient.connect({ site: SITE, email: "sam@example.com", token: "x" });
  const outer = await DocStore.open(dirname(kit.root));
  const before = await kit.docs();
  const items = await importInto(outer, { client, person, site: SITE }, "201", { folder: "", children: true });
  expect(items.map(({ result }) => result)).toEqual(["skipped", "skipped", "skipped", "skipped"]);
  expect(items[0]!.reason).toContain("sync");
  expect(await kit.docs()).toEqual(before);
  expect(await kit.read("confluence/overview/plans.md")).toContain("all plans");
});

describe("a first sync that cannot be finished", () => {
  it("uses another name next to a folder called Confluence", async () => {
    await mkdir(at("Confluence"));
    expect((await kit.start()).folder).toBe("confluence-2");
    expect(await kit.docs()).toHaveLength(5);
  });

  it.each([["/wiki/api/v2/spaces/7/pages", 500], ["/wiki/api/v2/pages/200/descendants", 0]])("leaves nothing behind when %s fails", async (path, status) => {
    await post("/api/confluence/import", { page: `https://${SITE}/wiki/spaces/7/pages/201` });
    const before = await readdir(kit.root, { recursive: true });
    kit.fake.failures.set(path, status);
    expect((await post("/api/mirror/start")).status).toBe(502);
    expect(await readdir(kit.root, { recursive: true })).toEqual(before);
    expect((await kit.ask("GET", "/api/mirror")).body).toEqual({ mirror: null });
    await kit.edit("plans.md", "all plans", "still mine");
    const info = await kit.ask<{ source: { key: string; pageId: string } }>("GET", "/api/confluence/page?path=plans.md");
    expect(info.body.source.pageId).toBe("201");
    const sourceKey = info.body.source.key;
    const preview = await kit.ask<{ approval: string }>("GET", "/api/confluence/compare?path=plans.md&mode=update&sourceKey=" + sourceKey);
    expect(preview.status, preview.body.error).toBe(200);
    const { hash: baseHash } = (await kit.ask<{ hash: string }>("GET", "/api/doc?path=plans.md")).body;
    const updated = await post("/api/confluence/original", { path: "plans.md", baseHash, sourceKey, comparison: preview.body.approval });
    expect(updated.status, updated.body.error).toBe(200);
    expect(kit.bodyOf("201")).toContain("still mine");
    expect(kit.writes()).toBe(1);
    kit.fake.failures.clear();
    expect(await kit.start()).toMatchObject({ error: null });
  });
});

describe("long titles", () => {
  it("in deep folders do not stop a sync", async () => {
    let parent = "200";
    for (let count = 0; count < 9; count += 1) {
      kit.addPage(String(300 + count), "返".repeat(78) + count, `body ${count}`, parent);
      parent = String(300 + count);
    }
    const view = await kit.start();
    expect(view).toMatchObject({ error: null, changes: [], conflicts: [] });
    expect(await kit.docs()).toHaveLength(14);
    expect((await kit.sync()).changes).toEqual([]);
    await post("/api/trash", { path: view.order.find((path) => path.split("/").length === 11)! });
    expect(kinds((await kit.view()).changes)).toHaveLength(1);
  });

  it("only cost the pages that cannot be saved at all", async () => {
    let parent = "200";
    for (let count = 0; count < 90; count += 1) {
      kit.addPage(String(300 + count), `${"返".repeat(60)}${count}`, `body ${count}`, parent);
      parent = String(300 + count);
    }
    const view = await kit.start();
    expect(view).toMatchObject({ errorCode: "incomplete", error: expect.stringContaining("too long"), changes: [], conflicts: [] });
    expect(await kit.docs()).toContain(REFUNDS);
    expect((await kit.docs()).length).toBeGreaterThan(15);
    expect((await kit.sync()).changes).toEqual([]);
    expect((await kit.plan()).steps).toEqual([]);
  });
});

describe("a page whose parent is not here", () => {
  it("because it could not be read stays under it, also when that page moves later", async () => {
    kit.fake.failures.set("/wiki/api/v2/pages/201", 500);
    expect(await kit.start()).toMatchObject({ errorCode: "incomplete", changes: [] });
    expect((await kit.plan()).steps).toEqual([]);
    kit.movePage("201", "204");
    kit.fake.failures.clear();
    expect(await kit.sync()).toMatchObject({ error: null, changes: [], conflicts: [] });
    expect(await kit.docs()).toEqual(["confluence/overview.md", NOTES, "confluence/overview/old-notes/plans.md", "confluence/overview/old-notes/plans/payouts.md", "confluence/overview/old-notes/plans/refunds.md"]);
  });

  it("because it is hidden from this account is not moved by a push, and follows when it shows", async () => {
    kit.movePage("202", "999");
    expect((await kit.start()).changes).toEqual([]);
    expect((await kit.plan()).steps).toEqual([]);
    expect((await kit.sync()).changes).toEqual([]);
    kit.addPage("999", "Hidden", "x", "200");
    expect((await kit.sync()).changes).toEqual([]);
    expect(await kit.docs()).toContain("confluence/overview/hidden/refunds.md");
  });
});
