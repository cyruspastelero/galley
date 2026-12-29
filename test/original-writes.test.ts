import { writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { hashFiles } from "../src/confluence/addresses.js";
import { htmlToAdf } from "../src/confluence/adf.js";
import { ConfluenceClient, type Person } from "../src/confluence/client.js";
import { PageLinks } from "../src/confluence/links.js";
import { type OriginalTarget, Publisher, PublishError, type PublishRequest } from "../src/confluence/publish.js";
import { ReplaceCanceller } from "../src/confluence/replace-cancel.js";
import { Replacer } from "../src/confluence/replace.js";
import { DocStore } from "../src/server/store.js";
import { startFakeConfluence } from "./fake-confluence.js";

const path = "local.md";
const site = "acme.atlassian.net";
const options = { canDraw: true, isAnyway: true, changeAuthor: true, pictures: new Map() };
let fake: Awaited<ReturnType<typeof startFakeConfluence>>;
let client: ConfluenceClient;
let person: Person;
let store: DocStore;
let links: PageLinks;
let changed: boolean;

beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);
beforeEach(async () => {
  store = await DocStore.open(await mkdtemp(join(tmpdir(), "galley-original-")));
  links = new PageLinks(store.root, "inclusive");
  await writeFile(join(store.root, path), "# Revised\n\nMy edits\n");
  fake = await startFakeConfluence();
  client = new ConfluenceClient({ site, email: "sam@example.com", token: "test-only" }, fake.url);
  person = await client.me();
  fake.pages.set("201", { id: "201", title: "Plans", spaceId: "7", authorId: "someone-else", version: 3, body: htmlToAdf("<p>Original</p>") });
  const { id, spaceId, title, version, url } = (await client.page("201"))!;
  await links.set(path, {
    site, pageId: id, spaceId, url, version, hash: "before",
    source: { accountId: person.accountId, title, trail: ["Projects"], detached: true },
  });
  changed = false;
});
afterEach(async () => {
  await fake.close();
  await rm(store.root, { recursive: true, force: true });
});

const link = async () => (await links.all())[path]!;
const writes = () => fake.requests.filter(({ method }) => method !== "GET").map(({ method, path }) => `${method} ${path}`);
const png = new Uint8Array(Buffer.from("89504e470d0a1a0a", "hex"));

async function withPicture() {
  await writeFile(join(store.root, path), "# Revised\n\n![Plot](plot.png)\n");
  await writeFile(join(store.root, "plot.png"), "first");
}

/** A regular linked page, with a comparison prepared by the server before the write. */
async function linked() {
  const saved = await link();
  if (saved.source) await links.adopt(path, saved);
  const sender = new Publisher(client, person, site, store, links);
  const replace = new Replacer(client, person, site, store, links, sender);
  const files = await hashFiles(store, ["plot.png", "plot.svg"]);
  const page = await client.page("201");
  const baseHash = (await store.read(path)).hash;
  const update = (pictures: PublishRequest["pictures"] = new Map()) => sender.publish({
    path, baseHash, spaceId: null, parentId: null, pageId: null, pictures, overwrite: null,
    reviewed: { page, files, agreesToGuess: false },
  });
  return { files, update, replace };
}

async function original(key = "source") {
  const target: OriginalTarget = {
    path, link: await link(), key, files: await hashFiles(store, ["plot.png"]),
    verify: async () => {
      if (changed) throw new PublishError("source-changed", "The local copy changed.");
    },
  };
  const sender = new Publisher(client, person, site, store, links, target);
  const update = async (extra: Partial<PublishRequest> = {}) => sender.publish({
    path, baseHash: (await store.read(path)).hash, spaceId: null, parentId: null, pageId: null,
    pictures: new Map(), overwrite: null, ...extra,
  });
  const replace = new Replacer(client, person, site, store, links, sender);
  const cancel = new ReplaceCanceller(client, person, site, links, sender);
  return { target, sender, update, replace, cancel };
}

it("authorizes just the recorded document, account and site, never a guessed link", async () => {
  const { sender, target } = await original();
  for (const other of [null, "different.md"]) await expect(sender.maySend(other)).rejects.toBeInstanceOf(PublishError);
  for (const values of [{ site: "other.atlassian.net" }, { source: undefined }, { source: { ...target.link.source!, accountId: "other" } }, { isGuess: true }, { pageId: "" }, { spaceId: "" }]) {
    const altered = new Publisher(client, person, site, store, links, { ...target, link: { ...target.link, ...values } });
    await expect(altered.maySend(path)).rejects.toBeInstanceOf(PublishError);
  }
  expect(writes()).toEqual([]);
});

it("never looks up a missing original by title or creates a new page", async () => {
  fake.pages.delete("201");
  await expect((await original()).update({ spaceId: "7" })).rejects.toBeInstanceOf(PublishError);
  expect(fake.requests.some(({ path }) => path.endsWith("/spaces/7/pages"))).toBe(false);
  expect(writes()).toEqual([]);
});

it("rejects another destination, a moved page and a source association changed before the claim", async () => {
  const { update, target } = await original();
  await expect(update({ pageId: "202" })).rejects.toBeInstanceOf(PublishError);
  await expect(update({ spaceId: "8" })).rejects.toBeInstanceOf(PublishError);
  fake.pages.get("201")!.spaceId = "8";
  await expect(update()).rejects.toBeInstanceOf(PublishError);
  fake.pages.get("201")!.spaceId = "7";
  await links.set(path, { ...target.link, hash: "another import" });
  await expect(update()).rejects.toMatchObject({ code: "source-changed" });
  expect(writes()).toEqual([]);
});

it("updates the exact shared-space page after approval for this copy, retaining its creator and source", async () => {
  fake.settings.personalSpace = "8";
  fake.pages.get("201")!.version += 1;
  const { update } = await original();
  const error = await update().catch((error: PublishError) => error);
  expect(error).toMatchObject({ code: "edited-in-confluence" });
  const overwrite = (error as PublishError).approval;
  await expect((await original("another source")).update({ overwrite })).rejects.toMatchObject({ code: "edited-in-confluence" });
  expect(writes()).toEqual([]);
  expect(await update({ overwrite })).toMatchObject({ created: false, isAuthor: false });
  expect(writes()).toEqual(["PUT /wiki/api/v2/pages/201"]);
  expect(await link()).toMatchObject({ pageId: "201", version: 5, source: { title: "Revised", trail: ["Projects"], detached: true } });
});

it("rechecks the local copy after reading the page and before writing", async () => {
  fake.hooks.push({ method: "GET", path: /pages\/201$/, change: () => { changed = true; } });
  await expect((await original()).update()).rejects.toMatchObject({ code: "source-changed" });
  expect(writes()).toEqual([]);
});

it("asks again before discarding page-only parts if the approved text changes", async () => {
  await links.set(path, { ...await link(), lost: ["Jira macro"] });
  const { update } = await original();
  const refusal = await update().catch((error: PublishError) => error);
  expect(refusal).toMatchObject({ code: "would-lose-content" });
  await writeFile(join(store.root, path), "# Revised\n\nDifferent edits\n");
  await expect(update({ overwrite: (refusal as PublishError).approval })).rejects.toMatchObject({ code: "would-lose-content" });
  expect(writes()).toEqual([]);
});

it("checks the page version again before the first attachment upload", async () => {
  await withPicture();
  fake.hooks.push({ method: "GET", path: /pages\/201$/, change: () => {
    fake.hooks.push({ method: "GET", path: /pages\/201$/, change: () => { fake.pages.get("201")!.version += 1; } });
  } });
  await expect((await original()).update()).rejects.toMatchObject({ code: "source-changed" });
  expect(writes()).toEqual([]);
});

it.each([1, 2])("refuses a drawn PNG for a native or missing image at index %i before any writes", async (index) => {
  await withPicture();
  const pictures = new Map([[index, png]]);
  const { replace, update } = await original();
  const plan = await replace.plan(path, options);
  await expect(update({ pictures })).rejects.toMatchObject({ code: "plan-changed" });
  await expect(replace.apply(path, plan.approval, { ...options, pictures })).rejects.toMatchObject({ code: "plan-changed" });
  expect(writes()).toEqual([]);
});

it("accepts the app's drawings of diagrams and SVGs, even for unchanged blocks", async () => {
  await writeFile(join(store.root, path), "# Revised\n\n![Plot](plot.svg)\n\n```mermaid\nflowchart LR\n  A --> B\n```\n");
  await writeFile(join(store.root, "plot.svg"), "<svg/>");
  const pictures = new Map([[1, png], [2, png]]);
  await (await linked()).update(pictures);
  expect(fake.attachments.get("201")).toEqual(["1-plot.png", "diagram-2.png"]);
  await (await linked()).update(pictures);
  expect(fake.uploads.get("201/1-plot.png")?.version).toBe(1);
});

it.each(["title", "version", "picture", "markdown"])("checks a linked page's %s just before uploading its first picture", async (field) => {
  await withPicture();
  const { update } = await linked();
  fake.hooks.push({ method: "GET", path: /pages\/201$/, change: () => {
    fake.hooks.push({ method: "GET", path: /pages\/201$/, change: () => {
      if (field === "title") fake.pages.get("201")!.title = "Changed";
      if (field === "version") fake.pages.get("201")!.version += 1;
      if (field === "picture") writeFileSync(join(store.root, "plot.png"), "second");
      if (field === "markdown") writeFileSync(join(store.root, path), "# Changed\n");
    } });
  } });
  await expect(update()).rejects.toBeInstanceOf(PublishError);
  expect(writes()).toEqual([]);
});

it("refuses a linked replacement after the reviewed picture changes", async () => {
  await withPicture();
  const { replace, files } = await linked();
  const plan = await replace.plan(path, options);
  await writeFile(join(store.root, "plot.png"), "second");
  await expect(replace.apply(path, plan.approval, { ...options, reviewedFiles: files })).rejects.toMatchObject({ code: "plan-changed" });
  expect(writes()).toEqual([]);
});

it("keeps the linked original if a picture changes while making its replacement", async () => {
  await withPicture();
  const { replace, files } = await linked();
  const plan = await replace.plan(path, options);
  fake.hooks.push({ method: "POST", path: /v2\/pages$/, change: () => writeFileSync(join(store.root, "plot.png"), "second") });
  const result = await replace.apply(path, plan.approval, { ...options, reviewedFiles: files });
  expect(result).toMatchObject({ isFinished: false, failed: expect.stringMatching(/picture/i) });
  expect(fake.pages.has("201")).toBe(true);
  expect(writes()).toEqual(["POST /wiki/api/v2/pages"]);
});

it("keeps the linked original when a picture changes during final trash checks", async () => {
  await withPicture();
  const { replace, files } = await linked();
  const plan = await replace.plan(path, options);
  fake.hooks.push({ method: "PUT", path: /pages\/101$/, change: () => {
    fake.hooks.push({ method: "GET", path: /201\/direct-children$/, change: () => writeFileSync(join(store.root, "plot.png"), "second") });
  } });
  const result = await replace.apply(path, plan.approval, { ...options, reviewedFiles: files });
  expect(result).toMatchObject({ isFinished: false, failed: expect.stringMatching(/picture/i) });
  expect(fake.pages.has("201")).toBe(true);
  expect(writes().some((line) => line.startsWith("DELETE"))).toBe(false);
});

it("publishes a linked replacement when the PNG matches its comparison", async () => {
  await withPicture();
  const { replace, files } = await linked();
  const plan = await replace.plan(path, options);
  const result = await replace.apply(path, plan.approval, { ...options, reviewedFiles: files });
  expect(result.isFinished).toBe(true);
  expect(fake.attachments.get("101")).toEqual(["new-3-1-plot.png"]);
});

it("will not create a replacement or move children when the original must stay in its shared space", async () => {
  fake.settings.personalSpace = "8";
  fake.pages.set("202", { ...fake.pages.get("201")!, id: "202", title: "Child", parentId: "201" });
  const { replace } = await original();
  const plan = await replace.plan(path, options);
  expect(plan.blocked).toMatch(/personal space/);
  await expect(replace.apply(path, plan.approval, options)).rejects.toMatchObject({ code: "cannot-replace" });
  expect(writes()).toEqual([]);
  expect(fake.pages.get("202")?.parentId).toBe("201");
});

it("binds a replacement review to the source and the reviewed picture bytes", async () => {
  await withPicture();
  const { replace, update } = await original();
  const plan = await replace.plan(path, options);
  expect(plan.blocked).toBe("");
  await expect((await original("different")).replace.apply(path, plan.approval, options)).rejects.toMatchObject({ code: "plan-changed" });
  await writeFile(join(store.root, "plot.png"), "second");
  await expect(update()).rejects.toBeInstanceOf(PublishError);
  await expect((await original()).replace.apply(path, plan.approval, options)).rejects.toMatchObject({ code: "plan-changed" });
  expect(writes()).toEqual([]);
});

it("keeps the original whole on a late local edit and resumes on the same copy after handoff", async () => {
  const { replace } = await original();
  const plan = await replace.plan(path, options);
  expect(plan.changeAuthor).toBe(true);
  fake.hooks.push({ method: "PUT", path: /pages\/101$/, change: () => {
    fake.hooks.push({ method: "GET", path: /201\/direct-children$/, change: () => { changed = true; } });
  } });
  const result = await replace.apply(path, plan.approval, options);
  expect(result).toMatchObject({ isFinished: false, failed: expect.stringMatching(/local copy changed/) });
  expect(fake.pages.has("201")).toBe(true);
  expect(await link()).toMatchObject({ pageId: "101", replacement: { from: "201", to: "101" }, source: { title: "Plans" } });
  changed = false;
  const resume = await original();
  await expect(resume.update()).rejects.toBeInstanceOf(PublishError);
  const again = await resume.replace.plan(path, options);
  expect(again.blocked).toBe("");
  expect((await resume.replace.apply(path, again.approval, options)).isFinished).toBe(true);
  expect(fake.trash.has("201")).toBe(true);
  expect(fake.pages.get("101")).toMatchObject({ title: "Revised", authorId: person.accountId });
  expect((await link()).source).toMatchObject({ title: "Revised", trail: ["Projects"], detached: true });
  expect((await link()).replacement).toBeUndefined();
  expect(writes().filter((line) => line === "POST /wiki/api/v2/pages")).toHaveLength(1);
});

it("does not mistake an archived original for a confirmed deletion at handoff or on retry", async () => {
  const { replace } = await original();
  const plan = await replace.plan(path, options);
  fake.hooks.push({ method: "PUT", path: /pages\/101$/, change: () => {
    fake.hooks.push({ method: "GET", path: /201\/direct-children$/, change: () => { fake.pages.get("201")!.status = "archived"; } });
  } });
  const result = await replace.apply(path, plan.approval, options);
  expect(result).toMatchObject({ isFinished: false, failed: expect.stringMatching(/trash/) });
  expect(writes().some((line) => line.startsWith("DELETE"))).toBe(false);
  const resume = await original();
  expect((await resume.replace.plan(path, options)).blocked).toMatch(/trash/);

  fake.trash.set("201", fake.pages.get("201")!);
  fake.pages.delete("201");
  const confirmed = await resume.replace.plan(path, options);
  expect(confirmed.blocked).toBe("");
  expect((await resume.replace.apply(path, confirmed.approval, options)).isFinished).toBe(true);
  expect(fake.pages.get("101")?.title).toBe("Revised");
  expect(writes().filter((line) => line === "POST /wiki/api/v2/pages")).toHaveLength(1);
});

it("preserves a manual rename that arrives while the original goes to the trash", async () => {
  const { replace } = await original();
  const plan = await replace.plan(path, options);
  fake.hooks.push({ method: "DELETE", path: /pages\/201$/, change: () => {
    const copy = fake.pages.get("101")!;
    copy.title = "Someone else’s title";
    copy.version += 1;
  } });
  expect((await replace.apply(path, plan.approval, options)).isFinished).toBe(false);
  expect(fake.pages.get("101")?.title).toBe("Someone else’s title");
  const resume = await original();
  expect((await resume.replace.plan(path, options)).blocked).toMatch(/title/);
});

it("checks the original last before trashing it, after checking the new copy", async () => {
  const { replace } = await original();
  const plan = await replace.plan(path, options);
  expect((await replace.apply(path, plan.approval, options)).isFinished).toBe(true);
  const trash = fake.requests.findIndex(({ method }) => method === "DELETE");
  expect(fake.requests[trash - 1]).toMatchObject({ method: "GET", path: "/wiki/api/v2/pages/201" });
});

it("does not mark a racing manual title as the approved one when resuming after trash", async () => {
  const { replace } = await original();
  const plan = await replace.plan(path, options);
  fake.hooks.push({ method: "DELETE", path: /pages\/201$/, change: () => { fake.failures.set("/wiki/api/v2/pages/101", 500); } });
  expect((await replace.apply(path, plan.approval, options)).isFinished).toBe(false);
  fake.failures.clear();
  const resume = await original();
  const again = await resume.replace.plan(path, options);
  fake.hooks.push({ method: "GET", path: /pages\/101$/, change: () => {
    fake.hooks.push({ method: "GET", path: /pages\/101$/, change: () => {
      const copy = fake.pages.get("101")!;
      copy.title = "Manual title";
      copy.version += 1;
    } });
  } });
  const interrupted = await resume.replace.apply(path, again.approval, options);
  expect(interrupted.isFinished).toBe(false);
  expect(interrupted.failed).toMatch(/trash/);
  expect((await link()).replacement).toBeDefined();
  expect(fake.pages.get("101")?.title).toBe("Manual title");
});

it.each(["me-1", "someone-else"])("keeps the original by %s when the new page changes at handoff", async (authorId) => {
  fake.pages.get("201")!.authorId = authorId;
  const { replace } = await original();
  const plan = await replace.plan(path, options);
  fake.hooks.push({ method: "PUT", path: /pages\/101$/, change: () => {
    fake.hooks.push({ method: "GET", path: /201\/direct-children$/, change: () => { fake.pages.get("101")!.version += 1; } });
  } });
  expect((await replace.apply(path, plan.approval, options)).isFinished).toBe(false);
  expect(fake.pages.has("201")).toBe(true);
  expect(writes().some((line) => line.startsWith("DELETE"))).toBe(false);
});

it("binds cancellation to the same local copy, account and incomplete replacement", async () => {
  const { replace } = await original();
  const plan = await replace.plan(path, options);
  fake.failures.set("/wiki/api/v2/pages/101", 500);
  expect((await replace.apply(path, plan.approval, options)).failed).toBeTruthy();
  fake.failures.clear();
  const { cancel } = await original();
  const drop = await cancel.plan(path);
  expect(drop.blocked).toBe("");
  await expect((await original("other")).cancel.apply(path, drop.approval)).rejects.toMatchObject({ code: "plan-changed" });
  const old = fake.pages.get("201")!;
  fake.pages.delete("201");
  await expect(cancel.apply(path, drop.approval)).rejects.toMatchObject({ code: "source-changed" });
  fake.pages.set("201", old);
  expect(fake.pages.has("101")).toBe(true);
  expect((await cancel.apply(path, drop.approval)).isCancelled).toBe(true);
  expect(fake.pages.has("201")).toBe(true);
  expect((await link()).replacement).toBeUndefined();
});
