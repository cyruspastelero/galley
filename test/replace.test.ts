import { rename } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { replace } from "../src/cli/replace.js";
import { type AdfNode, htmlToAdf } from "../src/confluence/adf.js";
import { PageLinks } from "../src/confluence/links.js";
import type { ReplacePlan, ReplaceResult } from "../src/confluence/replace.js";
import { type Kit, openKit, SITE } from "./mirror-kit.js";

let kit: Kit;
beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);
beforeEach(async () => void (kit = await prepareKit()));
afterEach(() => kit.close());

const PLANS = "confluence/overview/plans.md";
const text = (value: string, marks: AdfNode["marks"] = []): AdfNode => ({ type: "text", text: value, ...(marks.length ? { marks } : {}) });
const p = (...content: AdfNode[]): AdfNode => ({ type: "paragraph", content });
const picture = (id: string): AdfNode => ({ type: "mediaSingle", attrs: { layout: "center" }, content: [{ type: "media", attrs: { type: "file", id, collection: "contentId-201" } }] });
const macro = (key: string, parameters: object = {}): AdfNode => ({ type: "extension", attrs: { extensionType: "com.atlassian.confluence.macro.core", extensionKey: key, parameters } });
const BODY = [
  p(text("all plans"), text(" with a remark", [{ type: "annotation", attrs: { id: "c1", annotationType: "inlineComment" } }])),
  picture("file-201-chart.png"),
  macro("jira"),
  p(text("see above", [{ type: "link", attrs: { href: `https://${SITE}/wiki/spaces/ENG/pages/201#top` } }])),
];

/** "Plans" was written by an AI and by Sam, has a picture, a macro and a comment, and two pages under it. */
async function prepareKit(content: AdfNode[] = BODY): Promise<Kit> {
  const made = await openKit();
  Object.assign(made.fake.settings, { ownFiles: true, uniqueTitles: true });
  made.fake.names.set("ai-1", "Claude");
  made.fake.names.set("ai-2", "Cursor");
  made.addPage("201", "Plans", "", "200", content);
  Object.assign(made.fake.pages.get("201")!, { editors: ["me-1", "ai-1"], collaborators: ["ai-2"], position: 1 });
  made.fake.pages.get("204")!.position = 2;
  made.fake.attachments.set("201", ["chart.png", "notes.pdf"]);
  made.fake.labels.set("201", [{ prefix: "global", name: "planning" }]);
  made.fake.properties.set("201", [{ id: "1", key: "emoji-title-published", value: "1f680", version: { number: 1 } }]);
  made.fake.levels.set("201", "level-3");
  made.fake.comments.push({ id: "c1", on: "201", kind: "inline" }, { id: "c2", on: "c1", kind: "inline" });
  await made.start();
  return made;
}
const planOf = async (path = PLANS): Promise<ReplacePlan> => (await kit.ask<ReplacePlan>("GET", `/api/confluence/replace?path=${encodeURIComponent(path)}`)).body;
const apply = (approval: string, path = PLANS, more: object = {}) => kit.ask<ReplaceResult>("POST", "/api/confluence/replace", { path, approval, pictures: {}, ...more });
const run = async (): Promise<ReplaceResult> => (await apply((await planOf()).approval)).body;
const titled = (title: string) => [...kit.fake.pages.values()].filter((page) => page.title === title);
const freshPage = () => [...kit.fake.pages.values()].find(({ id, title }) => id !== "201" && title.startsWith("Plans"))!;
/** Confluence refuses the text of the new page, so only an empty copy is there. */
const halfMade = async (): Promise<void> => {
  kit.fake.hooks.push({ method: "PUT", path: /child\/attachment$/, change: () => kit.fake.failures.set(`/wiki/api/v2/pages/${freshPage().id}`, 500) });
  expect((await run()).failed).toBeTruthy();
  kit.fake.failures.clear();
};
const linkOf = async (path = "overview/plans.md") => (await new PageLinks(join(kit.root, "confluence")).all())[path]!;

describe("the plan for a fresh page", () => {
  it("says who is on the old one, what is lost and what happens, and changes nothing", async () => {
    const plan = await planOf();
    expect(plan).toMatchObject({ path: PLANS, title: "Plans", isNeeded: true, isContinuing: false, blocked: "", keepsOld: "", children: ["Payouts", "Refunds"] });
    expect(plan.names.sort()).toEqual(["Claude", "Cursor"]);
    expect(plan.lost.join(" ")).toMatch(/address.*comments.*likes.*history/i);
    expect(kit.writes()).toBe(0);
  });

  it("names docs that link to the old address", async () => {
    await kit.edit("confluence/overview/old-notes.md", "old text", "see [plans](plans.md)");
    await kit.push();
    expect((await planOf()).linkedFrom).toEqual(["confluence/overview/old-notes.md"]);
  });

  it("has nothing to do when only this person is listed, unless asked again", async () => {
    const path = "confluence/overview/old-notes.md";
    const plan = await planOf(path);
    expect(plan).toMatchObject({ isNeeded: false, names: [] });
    expect(await apply(plan.approval, path)).toMatchObject({ status: 409, body: { code: "not-needed" } });
    expect(kit.writes()).toBe(0);
    expect((await apply(plan.approval, path, { anyway: true })).body).toMatchObject({ isFinished: true });
  });

  it("does not call somebody nobody when their name is hidden", async () => {
    kit.fake.names.delete("ai-1");
    expect((await planOf()).names).toContain("Somebody whose name is hidden");
  });

  const blocked: [name: string, change: () => unknown, reason: RegExp][] = [
    ["is newer than the doc", () => kit.editPage("201", "newer"), /edited/],
    ["is only for some people", () => (kit.fake.pages.get("201")!.isRestricted = true), /only some people/i],
    ["has a folder under it", () => kit.fake.folders.set("300", { title: "Stuff", parentId: "201" }), /"Stuff"/],
  ];
  it.each(blocked)("stops when the page %s", async (_, change, reason) => {
    change();
    const plan = await planOf();
    expect(plan.blocked).toMatch(reason);
    expect((await apply(plan.approval)).status).toBe(409);
    expect(kit.writes()).toBe(0);
  });

  it("stops at the home page, and at a doc without a page", async () => {
    expect((await planOf("confluence/overview.md")).blocked).toMatch(/home page/);
    await kit.put("confluence/overview/new.md", "# New\n");
    expect(await kit.ask("GET", "/api/confluence/replace?path=confluence/overview/new.md")).toMatchObject({ status: 409, body: { code: "new-page" } });
  });

  it.each([
    ["a draw.io diagram", [p(text("a")), macro("drawio", { macroParams: { diagramName: { value: "flow" } } })], /drawio/],
    ["a draw.io diagram in an app's own form", [p(text("a")), macro("1a2b/static/diagram", { extensionTitle: "draw.io Diagram", guestParams: { diagramName: "flow" } })], /depend on the old page/],
    ["a draw.io diagram under its old name", [p(text("a")), macro("com.mxgraph.confluence.plugins.diagramly", { diagramName: "flow" })], /depend on the old page/],
    ["a macro that names the page", [p(text("a")), macro("viewfile", { page: "201" })], /viewfile/],
    ["a picture of another page", [p(text("a")), picture("file-999-other.png")], /another page/],
  ])("stops at %s, which would point at the old page", async (_, content, reason) => {
    await kit.close();
    kit = await prepareKit(content);
    expect((await planOf()).blocked).toMatch(reason);
  });

  it("refuses while syncing is off, and outside the copy", async () => {
    await kit.put("local.md", "# Local\n");
    expect((await kit.ask("GET", "/api/confluence/replace?path=local.md")).body.code).toBe("local-only");
    await kit.setSynced(false);
    expect((await kit.ask("GET", `/api/confluence/replace?path=${PLANS}`)).body.code).toBe("unsynced");
    expect((await kit.ask("GET", "/api/confluence/replace?path=../x/confluence/a.md")).status).toBe(400);
  });
});

/** One page with everything on it, the pages under it, and the doc still in its place. */
async function expectFresh(result: ReplaceResult): Promise<void> {
  expect(result).toMatchObject({ failed: null, isFinished: true, names: [] });
  const [fresh, ...others] = titled("Plans");
  expect(others).toEqual([]);
  expect(fresh!.id).not.toBe("201");
  expect(fresh!.editors!.every((id) => id === "me-1")).toBe(true);
  const body = JSON.stringify(fresh!.body);
  expect(body).toContain("all plans");
  expect(body).toContain('"extensionKey":"jira"');
  expect(body).toContain(`"id":"file-${fresh!.id}-chart.png","collection":"contentId-${fresh!.id}"`);
  expect(body).toContain(`/pages/${fresh!.id}#top`);
  expect(body).not.toMatch(/annotation|201/);
  expect(kit.fake.attachments.get(fresh!.id)!.sort()).toEqual(["chart.png", "notes.pdf"]);
  expect(kit.fake.labels.get(fresh!.id)).toEqual([{ prefix: "global", name: "planning" }]);
  expect(kit.fake.properties.get(fresh!.id)).toMatchObject([{ key: "emoji-title-published", value: "1f680" }]);
  expect(kit.fake.levels.get(fresh!.id)).toBe("level-3");
  expect(kit.fake.pages.size).toBe(5);
  for (const id of ["202", "203"]) expect(kit.fake.pages.get(id)?.parentId).toBe(fresh!.id);
  expect(fresh!.parentId).toBe("200");
  expect(kit.fake.trash.has("201")).toBe(true);
  expect((await linkOf()).pageId).toBe(fresh!.id);
  const view = await kit.sync();
  expect(view).toMatchObject({ error: null, changes: [], conflicts: [] });
  expect(view.order.slice(1, 4)).toEqual([PLANS, "confluence/overview/plans/payouts.md", "confluence/overview/plans/refunds.md"]);
  expect(await kit.docs()).toHaveLength(5);
  expect((await kit.plan()).steps).toEqual([]);
}

describe("making a fresh page", () => {
  it("copies everything, moves the pages under it, and trashes the old one last", async () => {
    const before = kit.fake.requests.length;
    await expectFresh(await run());
    const writes = kit.fake.requests.slice(before).filter(({ method }) => method !== "GET").map(({ method, path }) => `${method} ${path}`);
    expect(writes.findIndex((line) => line.startsWith("DELETE"))).toBeGreaterThan(writes.findLastIndex((line) => line.includes("/move/")));
    expect(await planOf()).toMatchObject({ isNeeded: false, isContinuing: false });
  });

  it("takes edits made here along", async () => {
    await kit.edit(PLANS, "all plans", "all new plans");
    const result = await run();
    expect(result.isFinished).toBe(true);
    expect(JSON.stringify(titled("Plans")[0]!.body)).toContain("all new plans");
    expect((await kit.view()).changes).toEqual([]);
  });

  it("finds a doc that was moved by hand", async () => {
    await rename(join(kit.root, "confluence/overview/old-notes.md"), join(kit.root, "confluence/overview/renamed.md"));
    expect((await planOf("confluence/overview/renamed.md")).blocked).toBe("");
  });

  it("asks again when the page or the doc changed after the plan", async () => {
    const { approval } = await planOf();
    kit.fake.pages.get("201")!.version += 1;
    expect(await apply(approval)).toMatchObject({ status: 409, body: { code: "plan-changed" } });
    kit.fake.pages.get("201")!.version -= 1;
    await kit.edit(PLANS, "all plans", "other plans");
    expect(await apply(approval)).toMatchObject({ status: 409, body: { code: "plan-changed" } });
    expect(kit.writes()).toBe(0);
  });

  it("keeps the old page when somebody edits it while the new one is made", async () => {
    const { approval } = await planOf();
    kit.fake.hooks.push({ method: "PUT", path: /\/child\/attachment$/, change: () => kit.editPage("201", "precious new words") });
    expect((await apply(approval)).body.failed).toMatch(/edited/);
    expect(kit.bodyOf("201")).toContain("precious new words");
    // The sync at the end brought the edit, and now the same new page is finished with it.
    expect((await kit.view()).conflicts).toEqual([]);
    expect(await kit.read(PLANS)).toContain("precious new words");
    expect(await planOf()).toMatchObject({ isContinuing: true, blocked: "" });
    expect((await run()).isFinished).toBe(true);
    expect(JSON.stringify(titled("Plans")[0]!.body)).toContain("precious new words");
    expect(kit.fake.pages.size).toBe(5);
  });

  it("keeps a page that somebody puts under the old one at the last moment", async () => {
    const { approval } = await planOf();
    kit.fake.hooks.push({ method: "PUT", path: /\/203\/move\/append/, change: () => kit.addPage("209", "Late", "late text", "201") });
    const { body } = await apply(approval);
    expect(body.isFinished).toBe(false);
    expect(kit.fake.pages.has("201")).toBe(true);
    expect((await run()).isFinished).toBe(true);
    expect(kit.fake.pages.get("209")?.parentId).toBe(titled("Plans")[0]!.id);
  });

  it("copies the files again on a second try, because they may have changed on the old page", async () => {
    const { approval } = await planOf();
    kit.fake.hooks.push({ method: "PUT", path: /v2\/pages\/\d+$/, change: () => kit.fake.attachments.set("201", ["chart.png", "notes.pdf", "late.png"]) });
    const { body } = await apply(approval);
    expect(body).toMatchObject({ isFinished: false, failed: expect.stringMatching(/files/) });
    expect(kit.fake.pages.has("201")).toBe(true);
    const before = kit.fake.requests.length;
    expect((await run()).isFinished).toBe(true);
    const uploads = kit.fake.requests.slice(before).filter(({ method, path }) => method === "PUT" && path.endsWith("/child/attachment"));
    expect(uploads).toHaveLength(3);
    expect(kit.fake.attachments.get(titled("Plans")[0]!.id)).toContain("late.png");
  });

  it("keeps the old page when a page under it did not move", async () => {
    const { approval } = await planOf();
    kit.fake.hooks.push({ method: "DELETE", path: /201$/, change: () => expect.unreachable("deleted") });
    const back = () => kit.fake.hooks.push({ method: "GET", path: /v2\/pages\/203$/, change: () => (kit.fake.pages.get("203")!.parentId = "201") });
    kit.fake.hooks.push({ method: "PUT", path: /\/203\/move\/append/, change: back });
    expect((await apply(approval)).body).toMatchObject({ isFinished: false, failed: expect.stringMatching(/"(Payouts|Refunds)"/) });
    expect(kit.fake.pages.has("201")).toBe(true);
  });

  it("stops at a page of somebody else that has the title of the copy", async () => {
    kit.addPage("210", "Plans (new copy of 201)", "theirs", "200");
    kit.fake.pages.get("210")!.authorId = "ai-1";
    expect((await planOf()).blocked).toMatch(/Somebody else/);
  });

  it("does not take a page I wrote for an unfinished copy, even at version one", async () => {
    kit.addPage("210", "Plans (new copy of 201)", "unrelated notes", "200");
    kit.fake.pages.get("210")!.version = 1;
    const plan = await planOf();
    expect(plan.blocked).toContain("Plans (new copy of 201)");
    expect((await apply(plan.approval)).status).toBe(409);
    expect(kit.bodyOf("210")).toContain("unrelated notes");
    expect(kit.writes()).toBe(0);
  });

  it("does not accept another copy with the same words after an uncertain create", async () => {
    kit.fake.failures.set("/wiki/api/v2/pages", 500);
    expect((await run()).failed).toBeTruthy();
    kit.fake.failures.clear();
    kit.addPage("210", "Plans (new copy of 201)", "This page is being made. Its text comes in a moment.", "200");
    kit.fake.pages.get("210")!.version = 1;
    expect((await planOf()).blocked).toContain("Plans (new copy of 201)");
    expect(kit.fake.pages.has("201")).toBe(true);
  });

  it("checks the final title before creating anything or moving children", async () => {
    await kit.edit(PLANS, "# Plans", "# Old notes");
    const plan = await planOf();
    expect(plan.blocked).toContain("Old notes");
    expect((await apply(plan.approval)).status).toBe(409);
    expect(kit.writes()).toBe(0);
    expect(kit.fake.pages.get("202")?.parentId).toBe("201");
  });

  it("lets me choose another title if the one I wanted was taken during the copy", async () => {
    await kit.edit(PLANS, "# Plans", "# Launch");
    kit.fake.hooks.push({ method: "POST", path: /\/label$/, change: () => kit.addPage("210", "Launch", "theirs", "200") });
    expect((await run()).failed).toContain("Launch");
    expect(kit.fake.pages.has("201")).toBe(true);
    expect(kit.fake.pages.get("202")?.parentId).toBe("201");
    await kit.edit(PLANS, "# Launch", "# A later launch");
    const plan = await planOf();
    expect(plan).toMatchObject({ title: "A later launch", blocked: "", isContinuing: true });
    expect((await apply(plan.approval)).body.isFinished).toBe(true);
    expect(kit.byTitle("A later launch")?.authorId).toBe("me-1");
    expect(kit.bodyOf("210")).toContain("theirs");
  });

  it("will not hand the doc to a copy credited to someone else on resume", async () => {
    await halfMade();
    freshPage().authorId = "someone-else";
    const plan = await planOf();
    expect(plan.blocked).toMatch(/somebody else/i);
    expect((await apply(plan.approval)).status).toBe(409);
    expect((await linkOf()).pageId).toBe("201");
  });

  it("checks the author of the new page before trashing the source", async () => {
    kit.fake.hooks.push({ method: "PUT", path: /\/203\/move\/append/, change: () => (freshPage().authorId = "someone-else") });
    expect((await run()).failed).toMatch(/somebody else/i);
    expect(kit.fake.pages.has("201")).toBe(true);
    expect((await planOf()).blocked).toMatch(/somebody else/i);
  });

  it("stops when Confluence did not keep what was sent, and leaves the old page whole", async () => {
    const { approval } = await planOf();
    const old = kit.bodyOf("201");
    const spoil = () => {
      const fresh = [...kit.fake.pages.values()].find(({ title }) => title.startsWith("Plans ("))!;
      fresh.body = { type: "doc", version: 1, content: [p(text("half of it"))] };
    };
    kit.fake.hooks.push({ method: "PUT", path: /v2\/pages\/\d+$/, change: () => kit.fake.hooks.push({ method: "GET", path: /v2\/pages\/\d+$/, change: spoil }) });
    const { body } = await apply(approval);
    expect(body).toMatchObject({ isFinished: false, failed: expect.stringMatching(/not the same/) });
    expect(kit.bodyOf("201")).toBe(old);
    expect((await linkOf()).pageId).toBe("201");
    await expectFresh(await run());
  });
});

describe("an old page this person may not delete", () => {
  beforeEach(() => void (kit.fake.pages.get("201")!.authorId = "ai-1"));

  const asMe = async () => (await kit.ask<ReplacePlan>("GET", `/api/confluence/replace?path=${PLANS}&changeAuthor=true`)).body;

  it("changes the author in the personal space only after that exact replacement was approved", async () => {
    const regular = await planOf();
    const plan = await asMe();
    expect(plan).toMatchObject({ previousAuthor: "Claude", newAuthor: "Sam Reyes", changeAuthor: true, keepsOld: "" });
    expect(plan.approval).not.toBe(regular.approval);
    expect((await apply(regular.approval, PLANS, { changeAuthor: true })).body.code).toBe("plan-changed");
    expect((await apply(plan.approval)).body.code).toBe("plan-changed");
    expect(kit.writes()).toBe(0);
    const { body } = await apply(plan.approval, PLANS, { changeAuthor: true });
    expect(body.isFinished, body.failed ?? "").toBe(true);
    expect(kit.fake.trash.get("201")?.authorId).toBe("ai-1");
    expect(kit.byTitle("Plans")?.authorId).toBe("me-1");
    expect(kit.fake.pages.get("202")?.parentId).toBe(kit.byTitle("Plans")?.id);
    expect((await linkOf()).pageId).toBe(kit.byTitle("Plans")?.id);
  });

  it("a change of author cannot turn a plan into permission for another space or author", async () => {
    const plan = await asMe();
    kit.fake.pages.get("201")!.authorId = "ai-2";
    expect((await apply(plan.approval, PLANS, { changeAuthor: true })).status).toBe(409);
    kit.fake.pages.get("201")!.authorId = "ai-1";
    kit.fake.settings.personalSpace = "8";
    expect((await asMe()).changeAuthor).toBe(false);
    expect((await apply(plan.approval, PLANS, { changeAuthor: true })).status).toBe(409);
    expect(kit.writes()).toBe(0);
  });

  it("leaves the original in place if the replacement loses its author before trashing", async () => {
    const plan = await asMe();
    kit.fake.hooks.push({ method: "PUT", path: /203\/move\/append/, change: () => { freshPage().authorId = "ai-2"; } });
    const { body } = await apply(plan.approval, PLANS, { changeAuthor: true });
    expect(body.isFinished).toBe(false);
    expect(body.failed).toBeTruthy();
    expect(kit.fake.pages.has("201")).toBe(true);
  });

  it("stays, with its address, until the person removes it. Then the new one gets its title", async () => {
    const plan = await planOf();
    expect(plan.keepsOld).toMatch(/did not create/);
    const { body } = await apply(plan.approval);
    expect(body).toMatchObject({ failed: null, isFinished: false, oldUrl: expect.stringContaining("/pages/201") });
    expect(kit.bodyOf("201")).toContain("all plans");
    expect(kit.fake.requests.some(({ method }) => method === "DELETE")).toBe(false);
    const view = await kit.sync();
    expect(view.error).toContain("/pages/201");
    expect(await kit.docs()).toHaveLength(5);
    expect((await run()).isFinished).toBe(false);
    // Until then the doc can still be published, without taking the title from the old page.
    await kit.edit(PLANS, "all plans", "all plans, still");
    expect((await kit.push()).failed).toBeNull();
    expect(kit.bodyOf("201")).not.toContain("still");
    kit.deletePage("201");
    await expectFresh(await run());
  });
});

describe("a failure at any moment", () => {
  type Mode = "before" | "after";
  /** Request number `count` never arrives, or its answer does not. */
  const failAt = (count: number, mode: Mode): { sent: () => number; stop: () => void } => {
    const real = globalThis.fetch;
    let sent = 0;
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      if (!String(input).startsWith(kit.fake.url) && !String(input).includes("/media/file")) return real(input, init);
      sent += 1;
      if (sent !== count) return real(input, init);
      if (mode === "after") await (await real(input, init)).arrayBuffer();
      throw new TypeError("fetch failed");
    });
    return { sent: () => sent, stop: () => vi.stubGlobal("fetch", real) };
  };

  it("answers with the result when only the sync after it fails, which shows as a sync error", async () => {
    const { approval } = await planOf();
    const send = kit.fake.failures;
    kit.fake.hooks.push({ method: "GET", path: /\/spaces\/7$/, change: () => kit.fake.hooks.push({ method: "GET", path: /\/spaces\/7$/, change: () => void send.set("/wiki/api/v2/spaces/7", 500) }) });
    const answer = await apply(approval);
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ isFinished: true, failed: null, names: [] });
    expect((await kit.view()).error).toBe("Confluence answered 500.");
    send.clear();
    await expectFresh(answer.body);
  });

  // Exercise every request without making one test wait for the whole sweep.
  const parts = 8;
  const batches = (["before", "after"] as const).flatMap((mode) =>
    Array.from({ length: parts }, (_, index) => ({ mode, part: index + 1 })),
  );
  it.each(batches)("leaves the page whole, and the next run finishes the same copy: $mode a request arrived, batch $part", { timeout: 300_000 }, async ({ mode, part }) => {
    const { approval } = await planOf();
    const counter = failAt(-1, "before");
    await apply(approval);
    counter.stop();
    const total = counter.sent();
    expect(total).toBeGreaterThan(20);
    const first = 1 + Math.floor(((part - 1) * total) / parts);
    const last = Math.floor((part * total) / parts);
    for (let count = first; count <= last; count += 1) {
      await kit.close();
      kit = await prepareKit();
      const old = kit.bodyOf("201");
      const plan = await planOf();
      const failing = failAt(count, mode);
      await apply(plan.approval);
      failing.stop();
      const where = `request ${count} of ${total}, ${mode} it arrived`;
      if (kit.fake.pages.has("201")) expect(kit.bodyOf("201"), where).toBe(old);
      else expect(JSON.stringify(kit.fake.pages.get((await linkOf()).pageId)?.body), where).toContain("all plans");
      // A sync in between must not take the unfinished copy for a page of its own.
      if (count % 2) {
        const { error } = await kit.sync();
        if (error) expect(error, where).toContain('Choose "Replace with a fresh page"');
        expect(await kit.docs(), where).toHaveLength(5);
        expect((await kit.view()).changes, where).toEqual([]);
      }
      const next = await planOf();
      if (next.isNeeded) await expectFresh((await apply(next.approval)).body);
      else expect(kit.fake.pages.size, where).toBe(5);
    }
  });
});

describe("without a copy of the space", () => {
  it("replaces a page in a team space beside the old one, which stays", async () => {
    await kit.close();
    kit = await openKit();
    kit.addPage("900", "Team page", "team text");
    Object.assign(kit.fake.pages.get("900")!, { spaceId: "99", editors: ["me-1", "ai-1"] });
    await kit.ask("POST", "/api/confluence/import", { page: `https://${SITE}/wiki/spaces/99/pages/900` });
    const plan = await planOf("team-page.md");
    expect(plan).toMatchObject({ blocked: "", keepsOld: expect.stringMatching(/personal space/) });
    const { body } = await apply(plan.approval, "team-page.md");
    expect(body).toMatchObject({ path: "team-page.md", isFinished: false, failed: null });
    expect(kit.bodyOf("900")).toContain("team text");
  });
});

describe("galley replace", () => {
  let printed = "";
  beforeEach(() => {
    printed = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => Boolean((printed += String(chunk))));
  });
  const flags = { apply: undefined, anyway: false, cancel: false, site: undefined, isJson: false };

  const approvalIn = (): string => /--apply (\w+)/.exec(printed)?.[1] ?? "";

  it("quotes a path with shell punctuation in the approval command", async () => {
    const file = "confluence/overview/next $steps.md";
    await kit.ask("POST", "/api/rename", { from: PLANS, to: file });
    await replace(join(kit.root, file), flags);
    expect(printed).toContain(`galley replace '${join(kit.root, file)}' --apply`);
  });

  it("shows the new creator and repeats the explicit author choice in the command", async () => {
    kit.fake.pages.get("201")!.authorId = "ai-1";
    const change = { ...flags, changeAuthor: true };
    await replace(join(kit.root, PLANS), change);
    expect(printed).toContain("Sam Reyes");
    expect(printed).toContain("--change-author");
    expect(kit.writes()).toBe(0);
    await replace(join(kit.root, PLANS), { ...change, apply: approvalIn() });
    expect(kit.fake.trash.has("201")).toBe(true);
    expect(kit.byTitle("Plans")?.authorId).toBe("me-1");
  });

  it("shows the plan first, and does exactly that with its approval", async () => {
    await replace(join(kit.root, PLANS), flags);
    expect(printed).toContain("Claude");
    expect(kit.writes()).toBe(0);
    await replace(join(kit.root, PLANS), { ...flags, apply: approvalIn() });
    expect(titled("Plans")[0]!.id).not.toBe("201");
  });

  it("does nothing when the page changed after the plan was shown", async () => {
    await replace(join(kit.root, PLANS), flags);
    kit.addPage("209", "Salary review", "secret", "201");
    await expect(replace(join(kit.root, PLANS), { ...flags, apply: approvalIn() })).rejects.toMatchObject({ code: "plan-changed" });
    expect(kit.writes()).toBe(0);
  });

  it("drops a half-made page with --cancel, after showing what goes", async () => {
    await halfMade();
    await replace(join(kit.root, PLANS), { ...flags, cancel: true });
    expect(printed).toContain("new copy of 201");
    expect(kit.fake.pages.size).toBe(6);
    await replace(join(kit.root, PLANS), { ...flags, cancel: true, apply: approvalIn() });
    expect(kit.fake.pages.size).toBe(5);
  });

  it("says when there is nothing to do, and prints JSON", async () => {
    const path = join(kit.root, "confluence/overview/old-notes.md");
    await replace(path, flags);
    expect(printed).toContain("Only you");
    expect(printed).toContain("--anyway");
    expect(kit.writes()).toBe(0);
    printed = "";
    await replace(path, { ...flags, isJson: true });
    expect(JSON.parse(printed)).toMatchObject({ isNeeded: false, path: expect.stringContaining("old-notes.md") });
  });
});
