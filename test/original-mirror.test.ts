import { rename } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { htmlToAdf } from "../src/confluence/adf.js";
import { ConfluenceClient } from "../src/confluence/client.js";
import { type PageLink, PageLinks } from "../src/confluence/links.js";
import { Mirror, type Session } from "../src/confluence/mirror.js";
import { placeholder } from "../src/confluence/replace-copy.js";
import { DocStore } from "../src/server/store.js";
import { type Kit, openKit, SITE } from "./mirror-kit.js";

let kit: Kit;
let mirror: Mirror;
let session: Session;
let sources: PageLinks;
let own: PageLinks;
const inside = "overview/plans.md";
const path = "confluence/" + inside;
const copy = "plans.md";
const temporary = "Plans (new copy of 201)";
const readSource = async () => (await sources.all())[copy];
const operation = async <T>(work: () => Promise<T>) => mirror.withOriginal(session, (await readSource())!, readSource, work);
const pending = (link: PageLink) => ({ from: "201", fromUrl: link.url, version: link.version, to: "900", title: "Plans", temporary });

beforeAll(() => void htmlToAdf("<p>ready</p>"), 60_000);
beforeEach(async () => {
  kit = await openKit();
  mirror = new Mirror(await DocStore.open(kit.root));
  session = { site: SITE, ...await ConfluenceClient.connect({ site: SITE, email: "sam@example.com", token: "x" }) };
  sources = new PageLinks(kit.root, "sources");
  own = new PageLinks(join(kit.root, "confluence"));
});
afterEach(() => kit.close());

async function start() {
  await kit.start();
  expect((await mirror.copy(path)).path).toBe(copy);
}

async function begin() {
  const source = (await readSource())!;
  await sources.swap(copy, source, { ...source, replacement: pending(source) });
  kit.addPage("900", temporary, "fresh content", "200");
  kit.fake.pages.get("900")!.version = 1;
}

async function handoff() {
  const source = (await readSource())!;
  await sources.swap(copy, source, {
    ...source, pageId: "900", url: source.url.replace("201", "900"), version: 1, former: [{ id: "201", attachments: {}, names: [] }],
  });
}

async function finish() {
  const source = (await readSource())!;
  kit.movePage("202", "900");
  kit.movePage("203", "900");
  kit.deletePage("201");
  kit.editPage("900", "final content", "Plans");
  await sources.swap(copy, source, { ...source, version: 2, replacement: undefined });
}

it("refreshes the canonical page after an update, leaving other mirror edits unsent", async () => {
  await start();
  await kit.edit("confluence/overview/plans/refunds.md", "refund text", "not ready");
  const result = await operation(async () => {
    kit.editPage("201", "new content");
    const source = (await readSource())!;
    await sources.swap(copy, source, { ...source, version: 4 });
    return "updated";
  });
  expect(result).toBe("updated");
  expect(await kit.read(path)).toContain("new content");
  expect((await own.all())[inside]).toMatchObject({ pageId: "201", version: 4 });
  expect((await kit.view()).changes).toMatchObject([{ title: "Refunds", kind: "edited" }]);
  expect(kit.writes()).toBe(0);
});

it("keeps a simultaneous local edit as a visible conflict", async () => {
  await start();
  await operation(async () => {
    await kit.edit(path, "all plans", "just edited");
    kit.editPage("201", "new content");
  });
  expect(await kit.read(path)).toContain("just edited");
  expect((await kit.view()).conflicts).toMatchObject([{ path }]);
  expect(kit.writes()).toBe(0);
});

it.each(["text", "picture", "missing", "deleted", "moved", "guessed", "replacement", "duplicate", "busy"])("refuses a write when the mirror owner is %s", async (problem) => {
  if (problem === "picture") {
    kit.fake.attachments.set("201", ["chart.png"]);
    kit.fake.pages.get("201")!.body.content.push({
      type: "mediaSingle", content: [{ type: "media", attrs: { type: "file", id: "file-chart.png", collection: "contentId-201", alt: "Chart" } }],
    });
  }
  await start();
  const link = (await own.all())[inside]!;
  if (problem === "text") await kit.edit(path, "all plans", "my plans");
  if (problem === "picture") await kit.put("confluence/overview/" + /!\[Chart\]\((assets\/[^)]+)\)/.exec(await kit.read(path))![1], "my chart");
  if (problem === "missing") await own.remove(inside);
  if (problem === "deleted") await mirror.trash(path);
  if (problem === "moved") await rename(join(kit.root, path), join(kit.root, "confluence/plans.md"));
  if (problem === "guessed") await own.set(inside, { ...link, isGuess: true });
  if (problem === "replacement") await own.set(inside, { ...link, replacement: pending(link) });
  if (problem === "duplicate") await own.set("overview/old-notes.md", link);
  const release = problem === "busy" ? await own.claim(inside) : null;
  const work = vi.fn(async () => "wrote");
  try {
    await expect(operation(work)).rejects.toMatchObject({ code: problem === "busy" ? "busy" : "source-changed" });
    expect(work).not.toHaveBeenCalled();
  } finally {
    await release?.();
  }
});

it("replaces the canonical page in place even when its new version is lower, preserving its children", async () => {
  await start();
  const child = "overview/plans/refunds.md";
  await own.placeUnder(child, "201");
  const before = await kit.docs();
  await operation(async () => {
    await begin();
    await handoff();
    await finish();
  });
  expect(await kit.docs()).toEqual(before);
  expect(await kit.read(path)).toContain("final content");
  expect((await own.all())[inside]).toMatchObject({ pageId: "900", version: 2 });
  expect((await own.all())[inside]?.source).toBeUndefined();
  const view = await kit.sync();
  expect(view.pageIds[path]).toBe("900");
  expect(view.conflicts).toEqual([]);
  expect(view.changes).toEqual([]);
  expect((await mirror.record())?.nodes.find(({ id }) => id === "202")?.parentId).toBe("900");
  expect((await own.all())[child]?.under).toBe("900");
  expect(await kit.trashed()).toEqual([]);
  expect(kit.writes()).toBe(0);
});

it("keeps a pending copy out of the tree before and after handoff, including sync between attempts", async () => {
  await start();
  const before = await kit.docs();
  expect(await operation(async () => { await begin(); return { failed: "interrupted" }; })).toEqual({ failed: "interrupted" });
  expect((await kit.sync()).pageIds[path]).toBe("201");
  expect(await kit.docs()).toEqual(before);
  await operation(handoff);
  const pendingView = await kit.sync();
  expect(pendingView.pageIds[path]).toBe("900");
  expect(pendingView.changes).toEqual([]);
  expect(await kit.docs()).toEqual(before);
  await operation(finish);
  expect(await kit.read(path)).toContain("final content");
  expect((await kit.sync()).error).toBeNull();
  expect(await kit.docs()).toEqual(before);
  expect(kit.writes()).toBe(0);
});

it("does not import a second page when an interrupted replacement is pending before a regular sync", async () => {
  await start();
  const before = await kit.docs();
  await begin();
  await kit.sync();
  expect(await kit.docs()).toEqual(before);
  await handoff();
  await kit.sync();
  expect(await kit.docs()).toEqual(before);
  await operation(finish);
  expect((await kit.sync()).pageIds[path]).toBe("900");
  expect(await kit.docs()).toEqual(before);
  expect(kit.writes()).toBe(0);
});

it("never treats a reused path as a replacement of the original", async () => {
  await start();
  await operation(async () => {
    const source = (await readSource())!;
    await sources.remove(copy);
    await sources.set(copy, { ...source, pageId: "999", url: source.url.replace("201", "999") });
  });
  expect((await own.all())[inside]?.pageId).toBe("201");
  expect(await kit.read(path)).toContain("all plans");
  expect(kit.writes()).toBe(0);
});

it("distinguishes a lost create response from an unrelated temporary title by its marker", async () => {
  await start();
  const before = await kit.docs();
  const source = (await readSource())!;
  const replacement = { ...pending(source), to: "", marker: "the-operation" };
  await sources.swap(copy, source, { ...source, replacement });
  kit.addPage("900", temporary, "", "200");
  const page = kit.fake.pages.get("900")!;
  page.version = 1;
  page.body = JSON.parse(placeholder(replacement.marker));
  await kit.sync();
  expect(await kit.docs()).toEqual(before);
  page.body = JSON.parse(placeholder("someone-else"));
  await kit.sync();
  expect(await kit.docs()).toHaveLength(before.length + 1);
  expect((await own.all())[inside]?.pageId).toBe("201");
  expect(kit.writes()).toBe(0);
});

it("does not lose the mirror owner after a crash between moving the children and assigning the new title", async () => {
  await start();
  const before = await kit.docs();
  await begin();
  await handoff();
  kit.movePage("202", "900");
  kit.movePage("203", "900");
  kit.deletePage("201");
  await kit.sync();
  expect(await kit.docs()).toEqual(before);
  expect(await kit.trashed()).toEqual([]);
  await operation(async () => {
    const source = (await readSource())!;
    kit.editPage("900", "final content", "Plans");
    await sources.swap(copy, source, { ...source, version: 2, replacement: undefined });
  });
  expect((await kit.sync()).pageIds[path]).toBe("900");
  expect(await kit.docs()).toEqual(before);
  expect(kit.writes()).toBe(0);
});

it("preserves the mirror path when the app closes just after finishing a replacement", async () => {
  await start();
  const before = await kit.docs();
  await begin();
  await handoff();
  await finish();
  const view = await kit.sync();
  expect(view.pageIds[path]).toBe("900");
  expect(view.changes).toEqual([]);
  expect(await kit.docs()).toEqual(before);
  expect(await kit.trashed()).toEqual([]);
  expect(kit.writes()).toBe(0);
});

it("ignores a stale listing of the old page and its children when the old id is in the trash", async () => {
  await start();
  const before = await kit.docs();
  await operation(async () => {
    await begin();
    await handoff();
    await finish();
    // The listing is stale. An individual lookup by status can already see the old page in the trash.
    kit.fake.pages.set("201", kit.fake.trash.get("201")!);
    kit.movePage("202", "201");
  });
  expect(await kit.docs()).toEqual(before);
  expect((await kit.sync()).changes).toEqual([]);
  expect(await kit.docs()).toEqual(before);
  expect((await mirror.record())?.nodes.find(({ id }) => id === "202")?.parentId).toBe("900");
  expect(kit.writes()).toBe(0);
});

it("preserves an unsent edit if replacement recovery runs on the next sync", async () => {
  await start();
  await begin();
  await handoff();
  await finish();
  await kit.edit(path, "all plans", "local change");
  const view = await kit.sync();
  expect(view.conflicts).toMatchObject([{ path }]);
  expect(view.pageIds[path]).toBe("900");
  expect(await kit.read(path)).toContain("local change");
  expect(await kit.trashed()).toEqual([]);
  expect(kit.writes()).toBe(0);
});

it("does not transfer or trash the mirror doc until Confluence confirms the new page belongs to this account", async () => {
  await start();
  const before = await kit.docs();
  await begin();
  await handoff();
  await finish();
  kit.fake.pages.get("900")!.authorId = "another-account";
  await expect(mirror.sync(session)).rejects.toMatchObject({ code: "source-changed" });
  expect((await own.all())[inside]?.pageId).toBe("201");
  expect(await kit.docs()).toEqual(before);
  expect(await kit.trashed()).toEqual([]);
  expect(kit.writes()).toBe(0);
});

it("keeps both pages independent if the old page was restored from the trash", async () => {
  await start();
  await begin();
  await handoff();
  await finish();
  kit.fake.pages.set("201", kit.fake.trash.get("201")!);
  kit.fake.trash.delete("201");
  const view = await kit.sync();
  expect(view.pageIds[path]).toBe("201");
  expect(Object.values(view.pageIds)).toContain("900");
  expect(await kit.read(path)).toContain("all plans");
  expect(kit.writes()).toBe(0);
});

it("detects competing replacements across roots and link views, before and after handoff", async () => {
  await start();
  const source = (await readSource())!;
  const outside = new PageLinks(join(kit.root, "..", "team"), "inclusive");
  const other = "other.md";
  const busy = (link: PageLink) => sources.hasOtherReplacement(copy, link);
  expect(await busy(source)).toBe(false);
  await begin();
  expect(await busy((await readSource())!)).toBe(false);
  await outside.set(other, { ...source, site: "other.atlassian.net", replacement: pending(source) });
  expect(await busy(source)).toBe(false);
  await outside.remove(other);
  await outside.set(other, { ...source, pageId: "900", replacement: pending(source) });
  expect(await busy(source)).toBe(true);
  expect(await busy({ ...source, pageId: "900" })).toBe(true);
  expect(await busy({ ...source, pageId: "204" })).toBe(false);
  await outside.remove(other);
  await outside.set(other, { ...source, source: undefined, replacement: pending(source) });
  await handoff();
  expect(await busy((await readSource())!)).toBe(true);
  await outside.remove(other);
  expect(await busy((await readSource())!)).toBe(false);
});
