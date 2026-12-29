import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type AdfNode, htmlToAdf } from "../src/confluence/adf.js";
import { configFolder } from "../src/confluence/config-folder.js";
import { PageLinks } from "../src/confluence/links.js";
import type { CancelPlan, CancelResult } from "../src/confluence/replace-cancel.js";
import type { ReplacePlan, ReplaceResult } from "../src/confluence/replace.js";
import { type Kit, openKit, SITE } from "./mirror-kit.js";

let kit: Kit;
beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);
beforeEach(async () => void (kit = await prepareKit()));
afterEach(() => kit.close());

const PLANS = "confluence/overview/plans.md";
const text = (value: string, href = ""): AdfNode => ({ type: "text", text: value, ...(href ? { marks: [{ type: "link", attrs: { href } }] } : {}) });
const p = (...content: AdfNode[]): AdfNode => ({ type: "paragraph", content });
const picture = (id: string, page: string): AdfNode => ({ type: "mediaSingle", attrs: { layout: "center" }, content: [{ type: "media", attrs: { type: "file", id, collection: `contentId-${page}` } }] });
const macro = (key: string, parameters: object = {}): AdfNode => ({ type: "extension", attrs: { extensionType: "com.atlassian.confluence.macro.core", extensionKey: key, parameters } });

async function prepareKit(content: AdfNode[] = [p(text("all plans"))], notes?: AdfNode[]): Promise<Kit> {
  const made = await openKit();
  Object.assign(made.fake.settings, { ownFiles: true, uniqueTitles: true });
  made.addPage("201", "Plans", "", "200", content);
  if (notes) made.addPage("204", "Old notes", "", "200", notes);
  made.fake.pages.get("201")!.editors = ["me-1", "ai-1"];
  made.fake.attachments.set("201", ["chart.png", "notes.pdf"]);
  await made.start();
  return made;
}
const restart = async (...content: Parameters<typeof prepareKit>): Promise<void> => {
  await kit.close();
  kit = await prepareKit(...content);
};
const planOf = async (path = PLANS): Promise<ReplacePlan> => (await kit.ask<ReplacePlan>("GET", `/api/confluence/replace?path=${encodeURIComponent(path)}`)).body;
const apply = (approval: string, path = PLANS) => kit.ask<ReplaceResult>("POST", "/api/confluence/replace", { path, approval, pictures: {} });
const run = async (path = PLANS): Promise<ReplaceResult> => (await apply((await planOf(path)).approval, path)).body;
const fresh = () => [...kit.fake.pages.values()].find(({ id, title }) => id !== "201" && title.startsWith("Plans"))!;
const lostOf = async (): Promise<string> => (await planOf()).lost.join("\n");
const linkOf = async () => (await new PageLinks(join(kit.root, "confluence")).all())["overview/plans.md"]!;
/** The new page is complete and has the doc, but the old one is not in the trash yet. */
const stopBeforeTrash = async (): Promise<void> => {
  kit.fake.hooks.push({ method: "PUT", path: /\/203\/move\/append/, change: () => kit.addPage("209", "Late", "late", "201") });
  expect((await run()).isFinished).toBe(false);
  expect((await linkOf()).pageId).not.toBe("201");
};
/** Right after the last page moved, so just before the old one goes. */
const beforeTrash = (change: () => void): void => void kit.fake.hooks.push({ method: "PUT", path: /\/203\/move\/append/, change });
const isOldThere = (): boolean => kit.fake.pages.has("201");

describe("files that somebody adds to the old page after the copy", () => {
  it("keeps the source if a file disappeared from the copy while replacement was stopped", async () => {
    await stopBeforeTrash();
    kit.fake.attachments.set(fresh().id, ["chart.png"]);
    const plan = await planOf();
    expect(plan.keepsOld || plan.blocked).toContain("notes.pdf");
    await apply(plan.approval);
    expect(isOldThere()).toBe(true);
  });

  it("checks the files on the copy again after the last child moves", async () => {
    beforeTrash(() => kit.fake.attachments.set(fresh().id, ["chart.png"]));
    expect((await run()).failed).toContain("notes.pdf");
    expect(isOldThere()).toBe(true);
  });

  it("notices even a same-size replacement of a file on the copy", async () => {
    await stopBeforeTrash();
    kit.fake.uploads.get(`${fresh().id}/notes.pdf`)!.version += 1;
    const plan = await planOf();
    expect(plan.keepsOld || plan.blocked).toContain("notes.pdf");
    await apply(plan.approval);
    expect(isOldThere()).toBe(true);
  });

  it("are named in the next plan, and copied before the old page goes", async () => {
    await stopBeforeTrash();
    kit.fake.attachments.get("201")!.push("added-later.docx");
    expect(await planOf()).toMatchObject({ isContinuing: true, newFiles: ["added-later.docx"], keepsOld: "" });
    expect((await run()).isFinished).toBe(true);
    expect(kit.fake.attachments.get(fresh().id)).toContain("added-later.docx");
  });

  it("keep the old page when they come at the last moment", async () => {
    const { approval } = await planOf();
    beforeTrash(() => kit.fake.attachments.get("201")!.push("late.docx"));
    expect((await apply(approval)).body).toMatchObject({ isFinished: false, failed: expect.stringContaining("late.docx") });
    expect(isOldThere()).toBe(true);
    expect((await run()).isFinished).toBe(true);
    expect(kit.fake.attachments.get(fresh().id)).toContain("late.docx");
  });

  it("keep it on a second try too", async () => {
    await stopBeforeTrash();
    const { approval } = await planOf();
    kit.fake.hooks.push({ method: "PUT", path: /\/209\/move\/append/, change: () => kit.fake.attachments.get("201")!.push("late.docx") });
    expect((await apply(approval)).body.failed).toContain("late.docx");
    expect(isOldThere()).toBe(true);
  });

  it("leave the old page to the person when a copied file has a new version there", async () => {
    await stopBeforeTrash();
    kit.fake.uploads.set("201/notes.pdf", { version: 2, size: 99 });
    expect((await planOf()).keepsOld).toMatch(/notes\.pdf.*\/pages\/201/);
    expect(await run()).toMatchObject({ isFinished: false, failed: null });
    expect(isOldThere()).toBe(true);
  });

  it("stop it when one does not arrive whole", async () => {
    const { approval } = await planOf();
    kit.fake.hooks.push({ method: "PUT", path: /v2\/pages\/\d+$/, change: () => expect.unreachable("sent the text") });
    const shorten = () => kit.fake.uploads.set(`${fresh().id}/notes.pdf`, { version: 1, size: 3 });
    kit.fake.hooks.push({ method: "PUT", path: /child\/attachment$/, change: () => kit.fake.hooks.push({ method: "GET", path: new RegExp("/pages/(?!201)\\d+/attachments$"), change: shorten }) });
    expect((await apply(approval)).body.failed).toMatch(/notes\.pdf.*whole/);
    expect((await linkOf()).pageId).toBe("201");
  });

  it("are found beyond the first page of a long list", async () => {
    kit.fake.settings.listSize = 1;
    expect((await run()).isFinished).toBe(true);
    expect(kit.fake.attachments.get(fresh().id)).toEqual(["chart.png", "notes.pdf"]);
  });
});

it("says so when the new page is gone and the old one is still there", async () => {
  await stopBeforeTrash();
  kit.fake.pages.delete(fresh().id);
  expect((await planOf()).blocked).toMatch(/new page is not in Confluence.*\/pages\/201/);
  expect(isOldThere()).toBe(true);
});

describe("comments", () => {
  it("are counted in the plan, with the answers", async () => {
    kit.fake.comments.push({ id: "c1", on: "201", kind: "footer" }, { id: "c2", on: "c1", kind: "footer" }, { id: "c3", on: "c2", kind: "footer" }, { id: "c4", on: "201", kind: "inline" });
    expect(await lostOf()).toMatch(/4 comments/);
  });

  it("that come after the plan ask for a new yes", async () => {
    kit.fake.comments.push({ id: "c1", on: "201", kind: "footer" });
    const { approval } = await planOf();
    kit.fake.comments.push({ id: "c2", on: "c1", kind: "footer" });
    expect(await apply(approval)).toMatchObject({ status: 409, body: { code: "plan-changed" } });
  });

  it("that come while the page is copied keep the old one, and the next plan has them", async () => {
    const { approval } = await planOf();
    beforeTrash(() => kit.fake.comments.push({ id: "c9", on: "201", kind: "inline" }));
    expect((await apply(approval)).body.failed).toMatch(/comment/);
    expect(isOldThere()).toBe(true);
    expect(await lostOf()).toMatch(/1 comment\b/);
    expect((await run()).isFinished).toBe(true);
  });
});

describe("links to the page's own files", () => {
  const wiki = `https://${SITE}/wiki`;
  // 201 in the short form that Confluence makes of a page id.
  const tiny = `${wiki}/x/yQ`;

  it("lead to the copies", async () => {
    await restart([
      p(text("a", `${wiki}/download/attachments/201/notes.pdf?version=1&modificationDate=5&api=v2`)),
      p(text("b", "/wiki/download/attachments/201/notes.pdf")),
      p(text("c", `${wiki}/spaces/ENG/pages/201/Plans?preview=%2F201%2F201-notes.pdf%2Fnotes.pdf`)),
      p(text("d", `${wiki}/pages/viewpageattachments.action?pageId=201`)),
      p(text("e", tiny)),
      { type: "mediaSingle", attrs: { layout: "center" }, content: [{ type: "media", attrs: { type: "external", url: `${wiki}/download/thumbnails/201/chart.png?width=300` } }] },
    ]);
    expect(await lostOf()).not.toContain("201");
    expect((await run()).isFinished).toBe(true);
    const [{ id }, body] = [fresh(), JSON.stringify(fresh().body)];
    expect(body).toContain(`${wiki}/download/attachments/${id}/notes.pdf"`);
    expect(body).toContain(`${wiki}/download/thumbnails/${id}/chart.png?width=300`);
    expect(body).toContain(`viewpageattachments.action?pageId=${id}`);
    expect(body).not.toMatch(/(?<!\d)201(?!\d)|\/x\/yQ/);
  });

  it("that Galley cannot change are named in the plan", async () => {
    const [gone, odd] = [`${wiki}/download/attachments/201/deleted.pdf`, `${wiki}/plugins/servlet/thing?page=201`];
    await restart([p(text("a", gone)), p(text("b", odd))]);
    const lost = await lostOf();
    expect(lost).toContain(gone);
    expect(lost).toContain(odd);
  });

  it("stay right when the paragraph is edited and pushed later", async () => {
    await restart([p(text("the notes", `${wiki}/download/attachments/201/notes.pdf`))]);
    await run();
    await kit.edit(PLANS, "the notes", "all the notes");
    expect((await kit.push()).failed).toBeNull();
    expect(JSON.stringify(fresh().body)).toContain("all the notes");
    expect(JSON.stringify(fresh().body)).toContain(`/download/attachments/${fresh().id}/notes.pdf`);
  });

  it.each([
    ["a picture", picture("file-201-chart.png", "201")],
    ["a draw.io diagram", macro("drawio", { macroParams: { pageId: { value: "201" }, diagramName: { value: "flow" } } })],
    ["a file link", p(text("x", `${wiki}/download/attachments/201/notes.pdf`))],
  ])("names other docs with %s from this page", async (_, node) => {
    await restart(undefined, [p(text("old text")), node]);
    expect((await planOf()).filesUsedBy).toEqual(["confluence/overview/old-notes.md"]);
  });
});

describe("what else belongs to a page", () => {
  const property = (id: string, key: string, value: unknown) => ({ id, key, value, version: { number: 1 } });
  const valuesOf = (id: string) => Object.fromEntries((kit.fake.properties.get(id) ?? []).map(({ key, value }) => [key, value]));

  it("keeps the width, the title emoji, the cover picture and the labels", async () => {
    kit.fake.properties.set("201", [
      property("1", "content-appearance-published", "full-width"),
      property("2", "emoji-title-published", "1f680"),
      property("3", "cover-picture-id-published", JSON.stringify({ id: "file-201-chart.png", position: 40 })),
      property("4", "editor", "v2"),
    ]);
    kit.fake.labels.set("201", [{ prefix: "global", name: "planning" }]);
    // Confluence gives a new page some of these by itself.
    kit.fake.hooks.push({ method: "PUT", path: /child\/attachment$/, change: () => kit.fake.properties.set(fresh().id, [property("9", "content-appearance-published", "default")]) });
    expect((await run()).isFinished).toBe(true);
    expect(valuesOf(fresh().id)).toEqual({
      "content-appearance-published": "full-width",
      "emoji-title-published": "1f680",
      "cover-picture-id-published": JSON.stringify({ id: `file-${fresh().id}-chart.png`, position: 40 }),
    });
    expect(kit.fake.labels.get(fresh().id)).toEqual([{ prefix: "global", name: "planning" }]);
  });

  it("names settings of apps, older versions of files and another owner", async () => {
    kit.fake.properties.set("201", [property("1", "some-app-state", { a: 1 })]);
    kit.fake.uploads.set("201/notes.pdf", { version: 4 });
    kit.fake.names.set("ai-1", "Robin");
    kit.fake.pages.get("201")!.ownerId = "ai-1";
    const lost = await lostOf();
    expect(lost).toContain("some-app-state");
    expect(lost).toMatch(/versions.*notes\.pdf/);
    expect(lost).toMatch(/Robin/);
  });

  it("stops when Confluence does not take a setting, and names it in the next plan", async () => {
    kit.fake.properties.set("201", [property("1", "emoji-title-published", "1f680")]);
    kit.fake.hooks.push({ method: "PUT", path: /child\/attachment$/, change: () => kit.fake.hooks.push({ method: "POST", path: /\/properties$/, change: () => kit.fake.failures.set(`/wiki/api/v2/pages/${fresh().id}/properties`, 403) }) });
    expect((await run()).failed).toMatch(/title emoji/);
    expect(isOldThere()).toBe(true);
    kit.fake.failures.clear();
    expect(await lostOf()).toMatch(/title emoji/);
    expect((await run()).isFinished).toBe(true);
  });

  it("stops when a setting was taken, but is not there", async () => {
    kit.fake.properties.set("201", [property("1", "emoji-title-published", "1f680")]);
    const forget = () => kit.fake.hooks.push({ method: "GET", path: /\/properties$/, change: () => kit.fake.properties.delete(fresh().id) });
    kit.fake.hooks.push({ method: "PUT", path: /child\/attachment$/, change: () => kit.fake.hooks.push({ method: "POST", path: /\/properties$/, change: forget }) });
    expect((await run()).failed).toMatch(/title emoji/);
    expect(isOldThere()).toBe(true);
  });

  it("gives the new page the same classification before any text is on it", async () => {
    kit.fake.levels.set("201", "level-3");
    let first = "";
    kit.fake.hooks.push({ method: "PUT", path: /classification-level$/, change: () => (first = JSON.stringify(fresh().body)) });
    expect((await run()).isFinished).toBe(true);
    expect(kit.fake.levels.get(fresh().id)).toBe("level-3");
    expect(first).toContain("being made");
  });
});

describe("a way back", () => {
  const cancelPlan = (path = PLANS) => kit.ask<CancelPlan>("GET", `/api/confluence/replace/cancel?path=${encodeURIComponent(path)}`);
  const cancel = (approval: string, path = PLANS) => kit.ask<CancelResult>("POST", "/api/confluence/replace/cancel", { path, approval });
  const halfMade = async (): Promise<void> => {
    kit.fake.hooks.push({ method: "PUT", path: /child\/attachment$/, change: () => kit.fake.failures.set(`/wiki/api/v2/pages/${fresh().id}`, 500) });
    expect((await run()).failed).toBeTruthy();
    kit.fake.failures.clear();
  };

  it("neither retries nor cancels over a person's edit after a failed page write", async () => {
    kit.fake.hooks.push({ method: "PUT", path: /v2\/pages\/\d+$/, change: () => kit.fake.failures.set(`/wiki/api/v2/pages/${fresh().id}`, 500) });
    expect((await run()).failed).toContain("500");
    kit.fake.failures.clear();
    expect(fresh().version).toBe(1);
    kit.editPage(fresh().id, "manual revision");
    const plan = await planOf();
    expect(plan.blocked).toMatch(/edited the new page/);
    expect((await apply(plan.approval)).status).toBe(409);
    const drop = (await cancelPlan()).body;
    expect(drop.blocked).toMatch(/edited the new page/);
    expect((await cancel(drop.approval)).status).toBe(409);
    expect(kit.bodyOf(fresh().id)).toContain("manual revision");
    expect(isOldThere()).toBe(true);
  });

  it.each(["comment", "file"])("asks again before cancelling if a %s was added to the copy", async (kind) => {
    await halfMade();
    const { approval } = (await cancelPlan()).body;
    const id = fresh().id;
    if (kind === "comment") kit.fake.comments.push({ id: "c1", on: id, kind: "footer" });
    else kit.fake.attachments.get(id)!.push("later.pdf");
    expect(await cancel(approval)).toMatchObject({ status: 409, body: { code: "plan-changed" } });
    expect(kit.fake.pages.has(id)).toBe(true);
  });

  it("checks the copy again after the last page check when cancelling", async () => {
    await halfMade();
    const { approval } = (await cancelPlan()).body;
    const id = fresh().id;
    const later = () => kit.fake.attachments.get(id)!.push("late.pdf");
    kit.fake.hooks.push({ method: "GET", path: /direct-children$/, change: () => kit.fake.hooks.push({ method: "GET", path: /direct-children$/, change: later }) });
    expect(await cancel(approval)).toMatchObject({ status: 409, body: { code: "plan-changed" } });
    expect(kit.fake.pages.has(id)).toBe(true);
  });

  it("stops before anything is made when a file is too large", async () => {
    kit.fake.uploads.set("201/notes.pdf", { version: 1, size: 51 * 1024 * 1024 });
    expect((await planOf()).blocked).toMatch(/50 MB.*notes\.pdf/);
    expect(kit.writes()).toBe(0);
  });

  it("removes only the copy, and the doc is as before", async () => {
    await halfMade();
    expect(await planOf()).toMatchObject({ isContinuing: true, canCancel: true });
    const { body: plan } = await cancelPlan();
    expect(plan).toMatchObject({ blocked: "", copyTitle: "Plans (new copy of 201)" });
    const copy = fresh().id;
    expect((await cancel(plan.approval)).body).toMatchObject({ isCancelled: true, failed: null });
    expect(kit.fake.trash.has(copy)).toBe(true);
    expect(isOldThere()).toBe(true);
    expect((await linkOf()).pageId).toBe("201");
    expect(await planOf()).toMatchObject({ isContinuing: false, canCancel: false });
    expect(await kit.sync()).toMatchObject({ error: null, changes: [], conflicts: [] });
    expect((await run()).isFinished).toBe(true);
  });

  it("asks again when the copy changed, and never removes one that somebody else worked on", async () => {
    await halfMade();
    const { body: plan } = await cancelPlan();
    const copy = fresh();
    kit.fake.pages.set(copy.id, { ...copy, version: copy.version + 1, editors: ["me-1", "ai-1"] });
    expect(await cancel(plan.approval)).toMatchObject({ status: 409, body: { code: "plan-changed" } });
    expect((await cancelPlan()).body.blocked).toMatch(/somebody else/i);
    expect((await cancel((await cancelPlan()).body.approval)).body.code).toBe("cannot-cancel");
    expect(kit.fake.pages.has(copy.id)).toBe(true);
  });

  it("does not take a page that only has the title of the copy for the copy", async () => {
    kit.fake.failures.set("/wiki/api/v2/pages", 500);
    await run();
    kit.fake.failures.clear();
    kit.addPage("210", "Plans (new copy of 201)", "my own words", "200");
    expect((await cancelPlan()).body.blocked).toBeTruthy();
    expect((await cancel((await cancelPlan()).body.approval)).status).toBe(409);
    expect(kit.fake.pages.has("210")).toBe(true);
  });

  it("only forgets a copy that is gone already", async () => {
    await halfMade();
    kit.deletePage(fresh().id);
    const { body: plan } = await cancelPlan();
    expect(plan).toMatchObject({ copyUrl: "", blocked: "" });
    expect((await cancel(plan.approval)).body.isCancelled).toBe(true);
    expect((await planOf()).isContinuing).toBe(false);
  });

  it("is closed once the new page has the doc, and when nothing was started", async () => {
    expect(await cancelPlan()).toMatchObject({ status: 409, body: { code: "cannot-cancel" } });
    await stopBeforeTrash();
    expect(await planOf()).toMatchObject({ isContinuing: true, canCancel: false });
    expect(await cancelPlan()).toMatchObject({ status: 409, body: { code: "cannot-cancel" } });
  });

  it("keeps the note when the copy could not be removed, so a second try works", async () => {
    await halfMade();
    const { body: plan } = await cancelPlan();
    kit.fake.hooks.push({ method: "GET", path: /direct-children$/, change: () => kit.addPage("211", "Under", "x", fresh().id) });
    expect((await cancel(plan.approval)).body.isCancelled ?? false).toBe(false);
    expect((await planOf()).isContinuing).toBe(true);
  });
});

describe("two Galleys at once, outside a copy of the space", () => {
  const PATH = "plans.md";
  beforeEach(async () => {
    await kit.close();
    kit = await openKit();
    Object.assign(kit.fake.settings, { ownFiles: true, uniqueTitles: true });
    kit.fake.pages.get("201")!.editors = ["me-1", "ai-1"];
    for (const id of ["202", "203"]) kit.fake.pages.delete(id);
    await kit.ask("POST", "/api/confluence/import", { page: `https://${SITE}/wiki/spaces/7/pages/201` });
  });
  const claimAs = (pid: number) => writeFile(join(configFolder(), "busy.json"), JSON.stringify({ [join(kit.root, PATH)]: { id: "x", pid, startedAt: Date.now() } }));
  const links = () => new PageLinks(kit.root);

  it("waits for its turn when another program works on this page", async () => {
    const { approval } = await planOf(PATH);
    await claimAs(process.ppid);
    expect(await apply(approval, PATH)).toMatchObject({ status: 409, body: { code: "busy" } });
    expect(await kit.ask("POST", "/api/confluence/publish", { path: PATH, baseHash: "", pictures: {} })).toMatchObject({ status: 409, body: { code: "busy" } });
    expect(kit.writes()).toBe(0);
  });

  it("goes on after one that crashed", async () => {
    const { approval } = await planOf(PATH);
    await claimAs(2 ** 30);
    expect((await apply(approval, PATH)).body.isFinished).toBe(true);
  });

  it("makes one new page, and the doc keeps it", async () => {
    vi.resetModules(); // A second program has its own memory.
    const { startServer } = await import("../src/server/server.js");
    const { ConfluenceClient } = await import("../src/confluence/client.js");
    vi.spyOn(ConfluenceClient, "connect").mockImplementation(async (credentials) => {
      const client = new ConfluenceClient(credentials, kit.fake.url, kit.fake.url, ({ hostname }) => hostname === "localhost");
      return { client, person: await client.me() };
    });
    const { keyOf } = await import("./key-of.js");
    const other = await startServer(kit.root, 0);
    const { approval } = await planOf(PATH);
    const second = fetch(`${other.url}/api/confluence/replace`, { method: "POST", headers: { "x-galley": keyOf(other) }, body: JSON.stringify({ path: PATH, approval, pictures: {} }) }).then(async (response) => (await response.json()) as ReplaceResult & { code?: string });
    const answers = [(await apply(approval, PATH)).body, await second];
    await other.close();
    expect(answers.filter(({ isFinished }) => isFinished)).toHaveLength(1);
    expect(answers.some(({ code }) => code === "busy" || code === "plan-changed")).toBe(true);
    const pages = [...kit.fake.pages.values()].filter(({ title }) => title.startsWith("Plans"));
    expect(pages).toHaveLength(1);
    expect((await links().all())[PATH]!.pageId).toBe(pages[0]!.id);
  });

  it("does not write an old link back when the doc moved meanwhile", async () => {
    const { approval } = await planOf(PATH);
    kit.fake.attachments.set("201", ["chart.png"]);
    const { approval: next } = await planOf(PATH);
    expect(next).not.toBe(approval);
    let moved: Promise<void> | undefined;
    kit.fake.hooks.push({ method: "PUT", path: /child\/attachment$/, change: () => (moved = links().move(PATH, "elsewhere.md")) });
    expect((await apply(next, PATH)).body.failed).toMatch(/moved/);
    await moved;
    const all = await links().all();
    expect(all[PATH]).toBeUndefined();
    expect(all["elsewhere.md"]!.pageId).toBe("201");
    expect(isOldThere()).toBe(true);
  });
});
