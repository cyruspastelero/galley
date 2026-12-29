import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { htmlToAdf } from "../src/confluence/adf.js";
import type { CancelPlan } from "../src/confluence/replace-cancel.js";
import type { ReplacePlan, ReplaceResult } from "../src/confluence/replace.js";
import { type Kit, openKit } from "./mirror-kit.js";

let kit: Kit;
beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);
beforeEach(async () => {
  kit = await openKit();
  Object.assign(kit.fake.settings, { ownFiles: true, uniqueTitles: true });
  kit.fake.pages.get("201")!.editors = ["me-1", "ai-1"];
  kit.fake.attachments.set("201", ["chart.png", "notes.pdf"]);
  kit.fake.labels.set("201", [{ prefix: "global", name: "planning" }]);
  await kit.start();
});
afterEach(() => kit.close());

const PLANS = "confluence/overview/plans.md";
const planOf = async (): Promise<ReplacePlan> => (await kit.ask<ReplacePlan>("GET", `/api/confluence/replace?path=${PLANS}`)).body;
const apply = (approval: string) => kit.ask<ReplaceResult>("POST", "/api/confluence/replace", { path: PLANS, approval, pictures: {} });
const run = async (): Promise<ReplaceResult> => (await apply((await planOf()).approval)).body;
const fresh = () => [...kit.fake.pages.values()].find(({ id, title }) => id !== "201" && title.startsWith("Plans"))!;
const isOldThere = (): boolean => kit.fake.pages.has("201");
const limit = (): void => void (kit.fake.pages.get("201")!.isRestricted = true);
const during = (method: string, path: RegExp, change: () => void): void => void kit.fake.hooks.push({ method, path, change });
/** Every write to the new page, or from here on. */
const writesSince = (start: number): string[] => kit.fake.requests.slice(start).filter(({ method }) => method !== "GET").map(({ method, path }) => `${method} ${path}`);
/** The new page is complete and has the doc, but the old one is not in the trash yet. */
const stopBeforeTrash = async (): Promise<void> => {
  during("PUT", /\/203\/move\/append/, () => kit.addPage("209", "Late", "late", "201"));
  expect((await run()).isFinished).toBe(false);
};
/** An empty copy, and the doc still has its old page. */
const halfMade = async (): Promise<void> => {
  during("PUT", /child\/attachment$/, () => kit.fake.failures.set(`/wiki/api/v2/pages/${fresh().id}`, 500));
  expect((await run()).failed).toBeTruthy();
  kit.fake.failures.clear();
};

describe("an old page that becomes closed to some people", () => {
  it("after the first try: nothing is copied, moved or deleted, and the plan says why", async () => {
    await stopBeforeTrash();
    kit.fake.attachments.get("201")!.push("salaries.xlsx");
    const { approval } = await planOf();
    limit();
    expect(await apply(approval)).toMatchObject({ status: 409, body: { code: "plan-changed" } });
    const plan = await planOf();
    expect(plan.blocked).toMatch(/only some people/i);
    // Its text is on the new page by now, and the reader has to know.
    expect(plan.blocked).toContain(`/pages/${fresh().id}`);
    const start = kit.fake.requests.length;
    expect((await apply(plan.approval)).body.code).toBe("cannot-replace");
    expect(writesSince(start)).toEqual([]);
    expect(kit.fake.attachments.get(fresh().id)).not.toContain("salaries.xlsx");
  });

  it("right before a later file is sent", async () => {
    await stopBeforeTrash();
    kit.fake.attachments.get("201")!.push("salaries.xlsx");
    const { approval } = await planOf();
    during("GET", /att-201-salaries\.xlsx\/download$/, limit);
    expect((await apply(approval)).body.failed).toMatch(/only some people/i);
    expect(kit.fake.attachments.get(fresh().id)).not.toContain("salaries.xlsx");
    expect(isOldThere()).toBe(true);
  });

  const moments: [name: string, method: string, path: RegExp, never: RegExp][] = [
    ["right after the plan", "GET", /spaces\/7\/pages$/, /attachment|move|label|DELETE/],
    ["while the files are copied", "GET", /att-201-notes\.pdf\/download$/, /attachment|PUT .*v2\/pages|move|label|DELETE/],
    ["after a file", "PUT", /child\/attachment$/, /PUT .*v2\/pages|move|label|DELETE/],
    ["while the text is sent", "PUT", /v2\/pages\/\d+$/, /move|label|DELETE/],
    ["while the labels are sent", "POST", /\/label$/, /append|DELETE/],
    ["while the first page under it moves", "PUT", /\/20[23]\/move\/append/, /DELETE/],
  ];
  it.each(moments)("%s: it stops there", async (_, method, path, never) => {
    const { approval } = await planOf();
    let at = 0;
    during(method, path, () => {
      at = kit.fake.requests.length;
      limit();
    });
    const { body } = await apply(approval);
    expect(at).toBeGreaterThan(0);
    expect(body).toMatchObject({ isFinished: false, failed: expect.stringMatching(/only some people/i) });
    expect(writesSince(at).filter((line) => never.test(line))).toEqual([]);
    expect(isOldThere()).toBe(true);
  });

  it("after the last file: the text is not sent", async () => {
    const { approval } = await planOf();
    during("PUT", /child\/attachment$/, () => during("GET", /\/attachments$/, limit));
    expect((await apply(approval)).body.failed).toMatch(/only some people/i);
    expect(JSON.stringify(fresh().body)).toContain("being made");
  });

  it("while the labels are sent: the doc keeps its old page, so the copy can be dropped", async () => {
    const { approval } = await planOf();
    during("POST", /\/label$/, limit);
    await apply(approval);
    expect((await planOf()).canCancel).toBe(true);
  });

  it("while the last page under it moves: it is not deleted", async () => {
    const { approval } = await planOf();
    during("PUT", /\/move\/append/, () => during("PUT", /\/move\/append/, limit));
    expect((await apply(approval)).body.failed).toMatch(/only some people/i);
    expect(["202", "203"].map((id) => kit.fake.pages.get(id)?.parentId)).toEqual([fresh().id, fresh().id]);
    expect(isOldThere()).toBe(true);
  });

  it("or moves to another place after the plan: the plan is shown again", async () => {
    const { approval } = await planOf();
    kit.fake.pages.get("201")!.parentId = "209";
    expect((await apply(approval)).body.code).toBe("plan-changed");
  });

  it("moves no second page under the new one once it is closed", async () => {
    const { approval } = await planOf();
    during("PUT", /\/20[23]\/move\/append/, limit);
    await apply(approval);
    expect(["202", "203"].filter((id) => kit.fake.pages.get(id)?.parentId === "201")).toHaveLength(1);
  });

  it("says whether the new page has the text already", async () => {
    during("GET", /att-201-chart\.png\/download$/, limit);
    const early = await run();
    expect(early.failed).not.toMatch(/has the text/);
    kit.fake.pages.get("201")!.isRestricted = false;
    during("POST", /\/label$/, limit);
    expect((await run()).failed).toMatch(/has the text.*everyone/);
  });

  it("before the new page is made: none is made", async () => {
    const { approval } = await planOf();
    during("GET", /spaces\/7\/pages$/, () => during("GET", /spaces\/7\/pages$/, limit));
    const start = kit.fake.requests.length;
    expect((await apply(approval)).body.failed).toMatch(/only some people/i);
    expect(writesSince(start)).toEqual([]);
  });

  it("right after the new page is made: not even its classification is sent", async () => {
    kit.fake.levels.set("201", "3");
    const { approval } = await planOf();
    during("POST", /v2\/pages$/, limit);
    const start = kit.fake.requests.length;
    expect((await apply(approval)).body.failed).toMatch(/only some people/i);
    expect(writesSince(start)).toEqual(["POST /wiki/api/v2/pages"]);
  });

  it("before a picture of the doc itself is sent", async () => {
    const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    await mkdir(join(kit.root, "confluence/overview/assets"), { recursive: true });
    await writeFile(join(kit.root, "confluence/overview/assets/own.png"), Buffer.from(pixel, "base64"));
    await kit.put(PLANS, `${await kit.read(PLANS)}\n![Own](assets/own.png)\n`);
    const { approval } = await planOf();
    during("PUT", /child\/attachment$/, () => during("PUT", /child\/attachment$/, () => during("GET", /\/attachments$/, limit)));
    expect((await apply(approval)).body.failed).toMatch(/only some people/i);
    expect(kit.fake.attachments.get(fresh().id)).toEqual(["chart.png", "notes.pdf"]);
  });

  it("because it moved under another page: it stops there", async () => {
    const { approval } = await planOf();
    during("GET", /att-201-notes\.pdf\/download$/, () => (kit.fake.pages.get("201")!.parentId = "204"));
    expect((await apply(approval)).body.failed).toMatch(/moved the old page/);
    expect(JSON.stringify(fresh().body)).toContain("being made");
  });

  it("because it moved after the first try: later files are left to the reader", async () => {
    await stopBeforeTrash();
    kit.fake.attachments.get("201")!.push("salaries.xlsx");
    kit.fake.pages.get("201")!.parentId = "204";
    expect((await planOf()).blocked).toMatch(/not in the same place/);
  });

  it("can still be finished when the old page stays anyway and nothing is left to copy", async () => {
    kit.fake.pages.get("201")!.authorId = "ai-1";
    expect(await run()).toMatchObject({ failed: null, isFinished: false });
    limit();
    expect((await planOf()).blocked).toBe("");
  });
});

describe("what is above the old page", () => {
  const under = (type: string, isHidden = false): void => {
    kit.fake.folders.set("300", { title: "Around", parentId: "200", type, isHidden });
    kit.fake.pages.get("201")!.parentId = "300";
  };

  it.each(["folder", "whiteboard", "database"])("counts when only some people may see a %s there", async (type) => {
    under(type, true);
    expect((await planOf()).blocked).toMatch(/only some people may see a page above/i);
    under(type);
    expect((await planOf()).blocked).toBe("");
  });

  it("counts however far up it is", async () => {
    for (let id = 1000; id < 1260; id += 1) kit.addPage(String(id), `Level ${id}`, "", id === 1000 ? "200" : String(id - 1));
    kit.fake.pages.get("201")!.parentId = "1259";
    expect((await planOf()).blocked).toBe("");
    kit.fake.pages.get("200")!.isHidden = true;
    expect((await planOf()).blocked).toMatch(/only some people may see a page above/i);
  });

  it("does not count when only editing it is limited, because that does not go for the pages under it", async () => {
    kit.fake.pages.get("200")!.isRestricted = true;
    expect((await run()).isFinished).toBe(true);
  });

  it("stops it when nobody can say who may see it", async () => {
    under("embed");
    expect((await planOf()).blocked).toMatch(/does not say who may see/);
    under("folder");
    kit.fake.failures.set("/wiki/api/v2/folders/300/restriction-state", 403);
    expect((await planOf()).blocked).toMatch(/you may not see/);
  });

  it("can be nothing at all: the new page is made at the top of the space too", async () => {
    delete kit.fake.pages.get("201")!.parentId;
    expect((await run()).isFinished).toBe(true);
    expect(fresh().parentId ?? null).toBeNull();
  });
});

it("a page that somebody moves away from the old one meanwhile stays where they put it", async () => {
  const { approval } = await planOf();
  during("POST", /\/label$/, () => (kit.fake.pages.get("202")!.parentId = "204"));
  expect((await apply(approval)).body.failed).toMatch(/moved "Refunds" away/);
  expect(kit.fake.pages.get("202")!.parentId).toBe("204");
});

it("a page under the old one that only some people may see stays that way", async () => {
  Object.assign(kit.fake.pages.get("202")!, { isHidden: true });
  expect((await run()).isFinished).toBe(true);
  expect(kit.fake.pages.get("202")).toMatchObject({ parentId: fresh().id, isHidden: true });
});

it("words that somebody wrote on the unfinished page are never written over", async () => {
  await halfMade();
  kit.editPage(fresh().id, "my own words");
  const plan = await planOf();
  expect(plan.blocked).toMatch(/edited the new page/);
  expect((await apply(plan.approval)).status).toBe(409);
  const { body: cancel } = await kit.ask<CancelPlan>("GET", `/api/confluence/replace/cancel?path=${PLANS}`);
  expect(cancel.blocked).toMatch(/edited the new page/);
  expect(kit.bodyOf(fresh().id)).toContain("my own words");
});

describe("the classification", () => {
  it("is in the plan, and a change after it asks again", async () => {
    kit.fake.levels.set("201", "3");
    const plan = await planOf();
    expect(plan.classification).toMatch(/"Level 3"/);
    kit.fake.levels.set("201", "4");
    expect(await apply(plan.approval)).toMatchObject({ status: 409, body: { code: "plan-changed" } });
  });

  it("that the old page got after the first try goes to the new one before anything else", async () => {
    await stopBeforeTrash();
    kit.fake.attachments.get("201")!.push("later.pdf");
    kit.fake.levels.set("201", "3");
    expect((await planOf()).classification).toMatch(/"Level 3"/);
    const start = kit.fake.requests.length;
    expect((await run()).isFinished).toBe(true);
    expect(kit.fake.levels.get(fresh().id)).toBe("3");
    expect(writesSince(start)[0]).toMatch(/classification-level/);
  });

  it("stops everything when Confluence refuses it", async () => {
    await stopBeforeTrash();
    kit.fake.levels.set("201", "3");
    const { approval } = await planOf();
    during("PUT", /classification-level$/, () => kit.fake.failures.set(`/wiki/api/v2/pages/${fresh().id}/classification-level`, 403));
    expect((await apply(approval)).body.failed).toMatch(/classification/);
    expect(isOldThere()).toBe(true);
    expect(kit.fake.pages.get("209")?.parentId).toBe("201");
  });

  it("stops when Confluence takes it, but the page does not have it", async () => {
    kit.fake.levels.set("201", "3");
    const { approval } = await planOf();
    during("PUT", /classification-level$/, () => during("GET", /classification-level$/, () => kit.fake.levels.delete(fresh().id)));
    const start = kit.fake.requests.length;
    expect((await apply(approval)).body.failed).toMatch(/classification/);
    expect(writesSince(start).filter((line) => line.includes("attachment"))).toEqual([]);
  });

  it("that somebody gave the new page is never changed", async () => {
    await stopBeforeTrash();
    kit.fake.levels.set("201", "3");
    kit.fake.levels.set(fresh().id, "5");
    const plan = await planOf();
    expect(plan.blocked).toMatch(/"Level 5".*"Level 3".*stricter/);
    expect((await apply(plan.approval)).status).toBe(409);
    expect(kit.fake.levels.get(fresh().id)).toBe("5");
    kit.fake.levels.delete("201");
    expect((await run()).isFinished).toBe(true);
    expect(kit.fake.levels.get(fresh().id)).toBe("5");
  });

  it("that somebody gives the new page right after the plan is not changed either", async () => {
    await stopBeforeTrash();
    kit.fake.levels.set("201", "3");
    const { approval } = await planOf();
    during("GET", /\/201\/footer-comments$/, () => during("GET", new RegExp(`/${fresh().id}/classification-level$`), () => during("GET", new RegExp(`/${fresh().id}/classification-level$`), () => kit.fake.levels.set(fresh().id, "5"))));
    expect((await apply(approval)).body.failed).toMatch(/stricter/);
    expect(kit.fake.levels.get(fresh().id)).toBe("5");
  });

  it("that somebody gives the new page as soon as it is there is not changed", async () => {
    kit.fake.levels.set("space-7", "1");
    kit.fake.levels.set("201", "3");
    during("GET", /classification-level\/default$/, () => kit.fake.levels.set(fresh().id, "5"));
    expect((await run()).failed).toMatch(/stricter/);
    expect(kit.fake.levels.get(fresh().id)).toBe("5");
  });

  it("that Galley gave follows a change on the old page", async () => {
    kit.fake.levels.set("201", "3");
    await stopBeforeTrash();
    kit.fake.levels.set("201", "4");
    expect((await run()).isFinished).toBe(true);
    expect(kit.fake.levels.get(fresh().id)).toBe("4");
  });

  it("that a new page only has from its space gives way to the one of the old page", async () => {
    kit.fake.levels.set("space-7", "1");
    kit.fake.levels.set("201", "3");
    during("PUT", /classification-level$/, () => undefined);
    during("POST", /v2\/pages$/, () => during("GET", /classification-level$/, () => kit.fake.levels.set(fresh().id, "1")));
    expect((await run()).isFinished).toBe(true);
    expect(kit.fake.levels.get(fresh().id)).toBe("3");
  });

  const moments: [name: string, method: string, path: RegExp, never: RegExp][] = [
    ["before the first file", "POST", /v2\/pages$/, /attachment|PUT .*v2\/pages\/\d+$|DELETE/],
    ["before the text", "PUT", /child\/attachment$/, /PUT .*v2\/pages\/\d+$|move|DELETE/],
    ["before the old page goes", "PUT", /\/20[23]\/move\/append/, /DELETE/],
  ];
  it.each(moments)("that changes %s stops it, and the next try has it", async (_, method, path, never) => {
    kit.fake.levels.set("201", "3");
    const { approval } = await planOf();
    let at = 0;
    during(method, path, () => {
      at = kit.fake.requests.length;
      kit.fake.levels.set("201", "4");
    });
    expect((await apply(approval)).body.failed).toMatch(/classification/);
    expect(writesSince(at).filter((line) => never.test(line))).toEqual([]);
    expect((await run()).isFinished).toBe(true);
    expect(kit.fake.levels.get(fresh().id)).toBe("4");
  });
});

it("a half-made page can still be dropped when the old one is closed", async () => {
  await halfMade();
  limit();
  expect(await planOf()).toMatchObject({ canCancel: true, blocked: expect.stringMatching(/only some people/i) });
  const { body: plan } = await kit.ask<CancelPlan>("GET", `/api/confluence/replace/cancel?path=${PLANS}`);
  expect(plan.blocked).toBe("");
  expect((await kit.ask<{ isCancelled: boolean }>("POST", "/api/confluence/replace/cancel", { path: PLANS, approval: plan.approval })).body.isCancelled).toBe(true);
});
