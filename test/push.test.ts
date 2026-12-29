import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type AdfNode, htmlToAdf } from "../src/confluence/adf.js";
import { ConfluenceClient } from "../src/confluence/client.js";
import { Importer } from "../src/confluence/import.js";
import { PageLinks } from "../src/confluence/links.js";
import { moveDoc } from "../src/confluence/move-doc.js";
import { Publisher } from "../src/confluence/publish.js";
import { type PushOptions, Pusher } from "../src/confluence/push.js";
import { relink } from "../src/core/relink.js";
import { DocStore } from "../src/server/store.js";
import { startFakeConfluence } from "./fake-confluence.js";

const SITE = "acme.atlassian.net";
const OPTIONS: PushOptions = { spaceId: null, canDraw: true };
let root: string;
let fake: Awaited<ReturnType<typeof startFakeConfluence>>;
let store: DocStore;
let links: PageLinks;
let pusher: Pusher;
let importer: Importer;

beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "galley-push-"));
  fake = await startFakeConfluence();
  const client = new ConfluenceClient({ site: SITE, email: "sam@example.com", token: "secret-token" }, fake.url, undefined, ({ hostname }) => hostname === "localhost");
  store = await DocStore.open(root);
  links = new PageLinks(store.root);
  importer = new Importer(client, SITE, store, links);
  pusher = new Pusher(client, SITE, store, links, new Publisher(client, await client.me(), SITE, store, links));
  // Overview > Plans > (Refunds, Payouts), and Overview > Old notes.
  fake.homes.set("7", "200");
  addPage("200", "Overview", "welcome");
  addPage("201", "Plans", "all plans", "200");
  addPage("202", "Refunds", "refund text", "201");
  addPage("203", "Payouts", "payout text", "201");
  addPage("204", "Old notes", "old text", "200");
});
afterEach(async () => {
  await fake.close();
  await rm(root, { recursive: true });
});

const p = (...content: AdfNode[]): AdfNode => ({ type: "paragraph", content });
const text = (value: string): AdfNode => ({ type: "text", text: value });
const addPage = (id: string, title: string, body: string, parentId?: string, content: AdfNode[] = [p(text(body))]): void =>
  void fake.pages.set(id, { id, title, spaceId: "7", version: 3, body: { type: "doc", version: 1, content }, ...(parentId ? { parentId } : {}) });
const bring = () => importer.run(`https://${SITE}/wiki/spaces/7`, { folder: "", children: true });
const put = async (path: string, markdown: string): Promise<void> => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), markdown);
};
const edit = async (path: string, from: string, to: string): Promise<void> => put(path, (await readFile(join(root, path), "utf8")).replace(from, to));
const remove = (path: string) => rm(join(root, path));
const plan = async (options = OPTIONS) => (await pusher.plan(options)).steps.map(({ action, title }) => `${action} ${title}`);
const push = async (options = OPTIONS) => pusher.apply((await pusher.plan(options)).approval, options);
const byTitle = (title: string) => [...fake.pages.values()].find((page) => page.title === title);
const writes = () => fake.requests.filter(({ method }) => method !== "GET").length;

describe("bringing a space here and sending it back", () => {
  it("has nothing to do right after an import", async () => {
    expect(await bring()).toHaveLength(5);
    expect(await plan()).toEqual([]);
  });

  it("brings back one page whose file was deleted, so the push no longer deletes it", async () => {
    await bring();
    await remove("overview/old-notes.md");
    expect(await plan()).toEqual(["delete Old notes"]);
    await importer.run(`https://${SITE}/wiki/spaces/7/pages/204`, { folder: "", children: false });
    expect(await plan()).toEqual([]);
  });

  it("includes pages that sit beside the home page", async () => {
    addPage("300", "Loose page", "beside home");
    expect((await bring()).map(({ title }) => title)).toContain("Loose page");
    expect(await plan()).toEqual([]);
  });

  it("creates, moves, updates and deletes in one go", async () => {
    await bring();
    await edit("overview/plans/refunds.md", "refund text", "better refund text");
    await moveDoc(store, links, "overview/plans/payouts.md", "overview/payouts.md");
    await remove("overview/old-notes.md");
    await put("overview/plans/fees.md", "# Fees\n\nnew text\n");
    expect(await plan()).toEqual(["create Fees", "move Payouts", "update Refunds", "delete Old notes"]);
    const { done, failed } = await push();
    expect(failed).toBeNull();
    expect(done).toHaveLength(4);
    expect(byTitle("Fees")?.parentId).toBe("201");
    expect(fake.pages.get("203")?.parentId).toBe("200");
    expect(JSON.stringify(fake.pages.get("202")?.body)).toContain("better refund text");
    expect(fake.pages.has("204")).toBe(false);
    expect(await plan()).toEqual([]);
  });

  it("only shows the plan until it is approved, and asks again when something changed", async () => {
    await bring();
    await remove("overview/old-notes.md");
    const before = writes();
    const { approval } = await pusher.plan(OPTIONS);
    await remove("overview/plans/payouts.md");
    await expect(pusher.apply(approval, OPTIONS)).rejects.toMatchObject({ code: "plan-changed" });
    expect(writes()).toBe(before);
    expect(fake.pages.size).toBe(5);
  });

  it("recognises files moved without Galley, even when they were edited too", async () => {
    await bring();
    await rename(join(root, "overview/plans/refunds.md"), join(root, "overview/refunds.md"));
    await rename(join(root, "overview/plans/payouts.md"), join(root, "overview/money-out.md"));
    await edit("overview/money-out.md", "payout text", "edited text");
    expect(await plan()).toEqual(["move Payouts", "move Refunds", "update Payouts"]);
    await push();
    expect(fake.pages.size).toBe(5);
    expect(fake.pages.get("202")?.parentId).toBe("200");
    expect(JSON.stringify(fake.pages.get("203")?.body)).toContain("edited text");
    expect(await plan()).toEqual([]);
  });

  it("moves a page under a new one, and links new docs to each other", async () => {
    await bring();
    await put("overview/archive.md", "# Archive\n\nSee [notes](zed.md).\n");
    await put("overview/zed.md", "# Zed\n\nSee [archive](archive.md).\n");
    await moveDoc(store, links, "overview/old-notes.md", "overview/archive/old-notes.md");
    expect((await push()).failed).toBeNull();
    expect(fake.pages.get("204")?.parentId).toBe(byTitle("Archive")?.id);
    expect(JSON.stringify(byTitle("Archive")?.body)).toContain(`/pages/${byTitle("Zed")?.id}`);
    expect(JSON.stringify(byTitle("Zed")?.body)).toContain(`/pages/${byTitle("Archive")?.id}`);
  });

  it("deletes the page of a doc trashed in the app, but not when the doc was imported again", async () => {
    await bring();
    await links.move("overview/old-notes.md", await store.trash("overview/old-notes.md"));
    expect((await pusher.plan(OPTIONS)).steps).toMatchObject([{ action: "delete", path: "overview/old-notes.md" }]);
    await bring();
    expect(await plan()).toEqual([]);
  });
});

describe("what a push will not do", () => {
  it("overwrite, or delete, a page somebody edited", async () => {
    await bring();
    await edit("overview/plans/refunds.md", "refund text", "mine");
    await remove("overview/old-notes.md");
    fake.pages.get("202")!.version = 4;
    fake.pages.get("204")!.version = 4;
    expect(await plan()).toEqual(["blocked Old notes", "blocked Refunds"]);
    const { steps } = await pusher.plan(OPTIONS);
    expect(steps[0]).not.toHaveProperty("reviewPageId");
    expect(steps[1]).toMatchObject({ path: "overview/plans/refunds.md", reviewPageId: "202" });
    expect((await push()).done).toEqual([]);
    expect(JSON.stringify(fake.pages.get("202")?.body)).toContain("refund text");
    expect(fake.pages.has("204")).toBe(true);
  });

  it.each(["guessed", "moved to another space"])("does not offer a single-page review for a link that was %s", async (state) => {
    await bring();
    const path = "overview/old-notes.md";
    await edit(path, "old text", "mine");
    fake.pages.get("204")!.version = 4;
    if (state === "guessed") await links.set(path, { ...(await links.all())[path]!, isGuess: true });
    else fake.pages.get("204")!.spaceId = "8";
    const { steps } = await pusher.plan(OPTIONS);
    expect(steps).toMatchObject([{ action: "blocked", path }]);
    expect(steps[0]).not.toHaveProperty("reviewPageId");
  });

  it("delete the home page, or a page with others under it that are not here", async () => {
    await bring();
    addPage("205", "Written later", "x", "204");
    await rm(join(root, "overview.md"));
    await remove("overview/old-notes.md");
    const { steps } = await pusher.plan(OPTIONS);
    expect(steps.map(({ action }) => action)).not.toContain("delete");
    expect(steps.find(({ title }) => title === "Old notes")?.detail).toContain("Written later");
  });

  it("remove parts of a page that Galley could not import", async () => {
    addPage("204", "Old notes", "", "200", [p(text("x")), { type: "extension", attrs: { extensionKey: "jira", extensionType: "a" } }]);
    await bring();
    await edit("overview/old-notes.md", "{kept:jira macro}", "Jira was here");
    expect(await plan()).toEqual(["blocked Old notes"]);
    expect((await pusher.plan(OPTIONS)).steps[0]).toMatchObject({ reviewPageId: "204" });
  });

  it("publish a doc whose picture is missing, or a diagram nobody drew", async () => {
    await bring();
    await put("overview/a.md", "# A\n\n![Chart](gone.png)\n");
    await put("overview/b.md", "# B\n\n```mermaid\nflowchart TD\n  A --> B\n```\n");
    await put("overview/a/child.md", "# Child\n\ntext\n");
    expect(await plan({ ...OPTIONS, canDraw: false })).toEqual(["blocked A", "blocked B", "blocked Child"]);
  });

  it("take over a page with the same title", async () => {
    await put("plans.md", "# Plans\n\nmine\n");
    expect(await plan({ spaceId: "7", canDraw: true })).toEqual(["blocked Plans"]);
    expect((await pusher.plan({ spaceId: "7", canDraw: true })).steps[0]).not.toHaveProperty("reviewPageId");
    await expect(plan()).rejects.toMatchObject({ code: "needs-space" });
  });

  it("delete anything after an earlier step failed", async () => {
    await bring();
    await edit("overview/plans/refunds.md", "refund text", "new");
    await remove("overview/old-notes.md");
    const { approval } = await pusher.plan(OPTIONS);
    const original = fake.pages.get("202")!;
    let reads = 0;
    // Readable while the plan is checked, then gone when it is written.
    fake.pages.get = function (id) {
      if (id === "202" && (reads += 1) > 4) return undefined;
      return Map.prototype.get.call(this, id) as typeof original | undefined;
    };
    const { failed } = await pusher.apply(approval, OPTIONS);
    expect(failed).toMatchObject({ title: "Refunds" });
    expect(fake.pages.has("204")).toBe(true);
  });
});

describe("moving docs", () => {
  it("takes the pages below along and keeps links and pictures working", async () => {
    addPage("204", "Old notes", "", "200", [p({ type: "text", text: "see", marks: [{ type: "link", attrs: { href: `https://${SITE}/wiki/spaces/7/pages/202` } }] })]);
    await bring();
    await moveDoc(store, links, "overview/plans.md", "overview/archive/roadmap.md");
    expect((await store.list()).map(({ path }) => path)).toContain("overview/archive/roadmap/refunds.md");
    expect(await readFile(join(root, "overview/old-notes.md"), "utf8")).toContain("(archive/roadmap/refunds.md)");
    expect(await plan()).toEqual([]);
  });

  it("changes only the addresses", () => {
    const before = "---\nurl: a.md\n---\n# T\n\n[a](a.md#part \"a.md\") ![p](<assets/p q.png>) `[a](a.md)` [w](https://x.y/a.md)\n\n[r]: a.md\n";
    const after = relink(before, "t.md", "deep/t.md", new Map([["a.md", "b/a.md"], ["t.md", "deep/t.md"]]));
    expect(after).toBe("---\nurl: a.md\n---\n# T\n\n[a](../b/a.md#part \"a.md\") ![p](<../assets/p%20q.png>) `[a](a.md)` [w](https://x.y/a.md)\n\n[r]: ../b/a.md\n");
  });

  it("does not replace a doc that is already there", async () => {
    await bring();
    await put("overview/new/refunds.md", "# Mine\n");
    await expect(moveDoc(store, links, "overview/plans.md", "overview/new.md")).rejects.toMatchObject({ code: "exists" });
    expect(await readFile(join(root, "overview/plans.md"), "utf8")).toContain("all plans");
  });
});
