import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AdfNode } from "../src/confluence/adf.js";
import type { PushPlan, PushResult } from "../src/confluence/push.js";
import { PageLinks } from "../src/confluence/links.js";
import { Mirrors } from "../src/confluence/mirrors.js";
import { type Kit, kinds, openKit, SITE } from "./mirror-kit.js";

const NOTES = "confluence/overview/old-notes.md";
const PLANS = "confluence/overview/plans.md";
const REFUNDS = "confluence/overview/plans/refunds.md";

let kit: Kit;
beforeEach(async () => {
  kit = await openKit();
  await kit.start();
});
afterEach(() => kit.close());

const putBack = (path: string) => kit.ask<{ path: string }>("POST", "/api/mirror/put-back", { path });
async function reviewAndSend(folder: string) {
  const plan = (await kit.ask<PushPlan>("POST", "/api/mirror/bulk/plan", { folder })).body;
  const result = (await kit.ask<PushResult>("POST", "/api/mirror/bulk", { folder, approval: plan.approval, pictures: {} })).body;
  return { plan, result };
}

describe("a page deleted in Confluence", () => {
  it.each(["untouched", "edited"])("asks what to do with an %s doc, and leaves it alone until then", async (what) => {
    if (what === "edited") await kit.edit(NOTES, "old text", "mine");
    const before = await kit.read(NOTES);
    kit.deletePage("204");
    for (let round = 0; round < 2; round += 1) {
      const { conflicts, changes } = await kit.sync();
      expect(conflicts).toEqual([{ path: NOTES, title: "Old notes", reason: expect.stringContaining("deleted in Confluence"), isMoved: false, isGone: true }]);
      expect(changes).toEqual([]);
    }
    expect(await kit.read(NOTES)).toBe(before);
    expect(await kit.trashed()).toEqual([]);
    expect(kit.writes()).toBe(0);
  });

  it.each(["untouched", "edited"])("comes back from an %s doc as a new page, once the plan is approved", async (what) => {
    if (what === "edited") await kit.edit(NOTES, "old text", "mine");
    const before = await kit.read(NOTES);
    kit.deletePage("204");
    await kit.sync();
    expect((await putBack(NOTES)).status).toBe(200);
    expect(await kit.view()).toMatchObject({ conflicts: [], changes: [{ path: NOTES, kind: "new" }] });
    expect(kit.writes()).toBe(0);

    const { plan, result } = await reviewAndSend("confluence/overview/old-notes");
    expect(kinds(plan.steps)).toEqual(["create Old notes"]);
    expect(result.failed).toBeNull();
    const page = kit.byTitle("Old notes")!;
    expect(page.id).not.toBe("204");
    expect(page.parentId).toBe("200");
    expect(kit.bodyOf(page.id)).toContain(what === "edited" ? "mine" : "old text");
    expect(await kit.read(NOTES)).toBe(before);
    expect(await kit.sync()).toMatchObject({ conflicts: [], changes: [] });
    expect((await kit.plan()).steps).toEqual([]);
  });

  it("goes to the trash here too when asked, and nothing is left to send", async () => {
    await kit.edit(NOTES, "old text", "mine");
    kit.deletePage("204");
    await kit.sync();
    expect(await kit.resolve(NOTES)).toMatchObject({ conflicts: [], changes: [] });
    expect(await kit.docs()).not.toContain(NOTES);
    expect((await kit.trashed()).join()).toContain("mine");
    expect((await kit.plan()).steps).toEqual([]);
  });

  it("can also be put back after it was removed from Confluence's trash", async () => {
    kit.fake.pages.delete("204");
    expect((await kit.sync()).conflicts).toMatchObject([{ path: NOTES, isGone: true }]);
    expect((await putBack(NOTES)).status).toBe(200);
    expect((await reviewAndSend("confluence/overview/old-notes")).result.failed).toBeNull();
    expect(kit.byTitle("Old notes")).toBeDefined();
  });

  it("is not made twice when somebody restored it in Confluence meanwhile", async () => {
    kit.deletePage("204");
    await kit.sync();
    kit.fake.pages.set("204", kit.fake.trash.get("204")!);
    kit.fake.trash.delete("204");
    expect(await putBack(NOTES)).toMatchObject({ status: 409, body: { code: "plan-changed" } });
    expect(await kit.sync()).toMatchObject({ conflicts: [], changes: [] });
    expect((await kit.plan()).steps).toEqual([]);
  });

  it("only goes back under a page that is there", async () => {
    kit.deletePage("202");
    kit.deletePage("203");
    kit.deletePage("201");
    expect((await kit.sync()).conflicts.map(({ path }) => path).sort()).toEqual([PLANS, "confluence/overview/plans/payouts.md", REFUNDS]);
    expect(await putBack(REFUNDS)).toMatchObject({ status: 409, body: { error: expect.stringContaining('"Plans"') } });
    expect((await putBack(PLANS)).status).toBe(200);
    expect((await putBack(REFUNDS)).status).toBe(200);
    const { plan, result } = await reviewAndSend("confluence/overview/plans");
    expect(kinds(plan.steps)).toEqual(["create Plans", "create Refunds", "blocked Payouts"]);
    expect(result.failed).toBeNull();
    expect(kit.byTitle("Refunds")!.parentId).toBe(kit.byTitle("Plans")!.id);
  });

  it("keeps the parts only Confluence can show, and says which ones went with the old page", async () => {
    const text = (value: string, marks: object[] = []) => ({ type: "text", text: value, ...(marks.length ? { marks } : {}) }) as AdfNode;
    const macro = { type: "extension", attrs: { extensionKey: "jira", extensionType: "com.atlassian.confluence.macro.core", localId: "one", parameters: {} } };
    kit.addPage("205", "Board", "", "200", [
      { type: "paragraph", content: [text("first words")] },
      macro,
      { type: "paragraph", content: [text("red words", [{ type: "textColor", attrs: { color: "#ff5630" } }])] },
      { type: "paragraph", content: [text("discussed", [{ type: "annotation", attrs: { id: "c1", annotationType: "inlineComment" } }])] },
    ]);
    await kit.sync();
    const board = "confluence/overview/board.md";
    await kit.edit(board, "first words", "my words");
    kit.deletePage("205");
    await kit.sync();
    expect((await putBack(board)).status).toBe(200);
    const { plan, result } = await reviewAndSend("confluence/overview/board");
    expect(kinds(plan.steps)).toEqual(["create Board"]);
    expect(plan.steps[0]!.notes.join()).toContain("inline comments");
    expect(result.failed).toBeNull();
    const body = kit.bodyOf(kit.byTitle("Board")!.id);
    for (const part of ["my words", '"extensionKey":"jira"', "#ff5630", "discussed"]) expect(body).toContain(part);
    expect(await kit.sync()).toMatchObject({ conflicts: [], changes: [] });
  });

  it("cannot be put back when its page is still there", async () => {
    await kit.edit(REFUNDS, "refund text", "mine");
    kit.editPage("202", "theirs");
    await kit.sync();
    expect(await putBack(REFUNDS)).toMatchObject({ status: 409, body: { code: "no-conflict" } });
    expect((await kit.view()).conflicts).toHaveLength(1);
  });
});

describe("a page deleted in Confluence, for a doc outside the synced space", () => {
  it("says the page is gone, and publishing makes a new one", async () => {
    await kit.put("guide.md", "# Guide\n\nsteps\n");
    const links = new PageLinks(kit.root);
    kit.addPage("300", "Guide", "steps");
    await links.set("guide.md", { pageId: "300", spaceId: "7", site: SITE, url: `https://${SITE}/wiki/pages/300`, version: 3, hash: "" });
    kit.deletePage("300");
    await new Mirrors().change(kit.root, () => null);
    const compare = await kit.ask("GET", "/api/confluence/compare?path=guide.md&mode=update");
    expect(compare).toMatchObject({ status: 409, body: { code: "page-gone" } });
    const { hash } = (await kit.ask<{ hash: string }>("GET", "/api/doc?path=guide.md")).body;
    const sent = await kit.ask("POST", "/api/confluence/publish", { path: "guide.md", baseHash: hash, spaceId: "7", parentId: "200", pictures: {} });
    expect(sent).toMatchObject({ status: 200, body: { created: true } });
    expect(kit.byTitle("Guide")!.parentId).toBe("200");
  });
});
