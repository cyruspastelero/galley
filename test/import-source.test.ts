import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { htmlToAdf } from "../src/confluence/adf.js";
import { changedPictures } from "../src/confluence/addresses.js";
import { ConfluenceClient } from "../src/confluence/client.js";
import { Importer } from "../src/confluence/import.js";
import { PageLinks } from "../src/confluence/links.js";
import { importInto, Mirror, type Session } from "../src/confluence/mirror.js";
import { DocStore } from "../src/server/store.js";
import { type Kit, openKit, SITE } from "./mirror-kit.js";

let kit: Kit;
let store: DocStore;
let session: Session;
let ordinary: PageLinks;
let sources: PageLinks;
let inclusive: PageLinks;
const options = { folder: "", children: false };
const bring = (id: string, children = false) => importInto(store, session, id, { folder: "", children });

beforeAll(() => void htmlToAdf("<p>ready</p>"), 60_000);
beforeEach(async () => {
  kit = await openKit();
  store = await DocStore.open(kit.root);
  session = { site: SITE, ...await ConfluenceClient.connect({ site: SITE, email: "sam@example.com", token: "x" }) };
  ordinary = new PageLinks(kit.root);
  sources = new PageLinks(kit.root, "sources");
  inclusive = new PageLinks(kit.root, "inclusive");
});
afterEach(() => kit.close());

it("serializes two copies of one remote page across roots without blocking other pages or document claims", async () => {
  const other = new PageLinks(join(kit.root, "another"), "inclusive");
  const starts = await Promise.all([sources.claimPage(SITE, "202"), other.claimPage(SITE, "202")]);
  expect(starts.filter(Boolean)).toHaveLength(1);
  const release = starts.find((claim) => claim !== null)!;
  const separate = await Promise.all([
    ordinary.claimPage(SITE, "203"), other.claimPage("other.atlassian.net", "202"), sources.claim("@page/" + SITE + "/202"),
  ]);
  expect(separate.every(Boolean)).toBe(true);
  await release();
  const next = await other.claimPage(SITE, "202");
  expect(next).toBeTypeOf("function");
  await release();
  expect(await sources.claimPage(SITE, "202")).toBeNull();
  for (const end of [...separate, next]) await end!();
});

it("remembers the account and remote parents even for a single unchanged import, until the mirror takes over", async () => {
  await new Importer(session.client, SITE, store, ordinary).run("202", options);
  expect(await sources.all()).toEqual({});
  expect(await bring("202")).toMatchObject([{ path: "refunds.md", result: "unchanged" }]);
  const link = (await sources.all())["refunds.md"];
  expect(link).toMatchObject({
    pageId: "202", spaceId: "7", site: SITE, version: 3, hash: (await store.read("refunds.md")).hash,
    source: { accountId: "me-1", title: "Refunds", trail: ["7", "Overview", "Plans"], detached: false },
  });
  expect((await ordinary.all())["refunds.md"]).toEqual(link);
  await kit.start();
  expect(await sources.all()).toEqual({});
  expect((await ordinary.all())["confluence/overview/plans/refunds.md"]?.pageId).toBe("202");
});

it("keeps imports beside a mirror private, including their page and folder names after a local rename", async () => {
  await kit.start();
  kit.addPage("500", "Team", "page");
  kit.fake.folders.set("501", { title: "Folder", parentId: "500", spaceId: "99" });
  kit.addPage("502", "Child", "child", "501");
  for (const id of ["500", "502"]) kit.fake.pages.get(id)!.spaceId = "99";
  await bring("500", true);
  const child = "team/folder/child.md";
  expect((await sources.all())[child]?.source).toEqual({ accountId: "me-1", title: "Child", trail: ["99", "Team", "Folder"], detached: true });
  expect((await ordinary.all())[child]).toBeUndefined();
  expect((await inclusive.all())[child]?.pageId).toBe("502");
  expect(await ordinary.ownerOf(SITE, "502", "other.md")).toBeNull();
  expect(await new PageLinks(join(kit.root, "team")).above(SITE)).toEqual([]);
  expect((await kit.ask("POST", "/api/rename", { from: child, to: "other.md" })).status).toBe(200);
  expect(await bring("502")).toMatchObject([{ path: "other.md", result: "unchanged" }]);
  expect((await sources.all())["other.md"]?.source?.trail).toEqual(["99", "Team", "Folder"]);
  expect((await kit.plan()).steps).toEqual([]);
  await ordinary.add("other.md");
  expect((await inclusive.all())["other.md"]).toBeUndefined();
});

it("never imports over a mirror page and never retargets a source to another account or space", async () => {
  await kit.start();
  expect(await bring("202")).toMatchObject([{ path: "refunds.md", result: "created" }]);
  expect(Object.keys(await sources.all())).toEqual(["refunds.md"]);
  const before = await sources.all();
  kit.editPage("202", "new text");
  const another = { ...session, person: { ...session.person, accountId: "another" } };
  expect(await importInto(store, another, "202", options)).toMatchObject([{ result: "skipped" }]);
  kit.fake.pages.get("202")!.spaceId = "99";
  expect(await bring("202")).toMatchObject([{ result: "skipped" }]);
  expect(await sources.all()).toEqual(before);
  expect(await kit.read("refunds.md")).toContain("refund text");
  expect(await kit.read("confluence/overview/plans/refunds.md")).toContain("refund text");
});

it("refuses to adopt another account's personal import during initial sync", async () => {
  await bring("202");
  const before = await sources.all();
  const other = { ...session, person: { ...session.person, accountId: "other" } };
  await expect(new Mirror(store).start(other)).rejects.toMatchObject({ code: "conflict" });
  expect(await sources.all()).toEqual(before);
  expect(await kit.docs()).toEqual(["refunds.md"]);
});

it("preserves the source on update and verified replacement, and refuses to reimport either unfinished page", async () => {
  await kit.start();
  await bring("202");
  const path = "refunds.md";
  const link = (await sources.all())[path]!;
  const { source, ...rest } = link;
  await inclusive.set(path, rest);
  expect((await sources.all())[path]?.source).toEqual(source);
  const pending = { from: link.pageId, fromUrl: link.url, version: link.version, to: "900", temporary: "Copy", title: "Refunds" };
  const seen = (await inclusive.all())[path]!;
  const replacement = (await inclusive.swap(path, seen, { ...rest, replacement: pending }))!;
  await inclusive.set(path, { ...rest, replacement: undefined });
  expect((await sources.all())[path]?.replacement).toEqual(pending);
  expect((await kit.ask("POST", "/api/mirror/add", { path, under: null })).status).toBe(409);
  kit.addPage("900", "Copy", "in progress");
  kit.editPage("202", "conflicting text");
  for (const id of ["202", "900"]) expect(await bring(id)).toMatchObject([{ result: "skipped" }]);
  expect((await sources.all())[path]).toEqual(replacement);
  const transferred = await inclusive.swap(path, replacement, { ...rest, replacement: pending, pageId: "900", url: `https://${SITE}/wiki/pages/900` });
  expect(transferred?.source).toEqual(source);
  expect((await ordinary.all())[path]).toBeUndefined();
  expect((await sources.all())[path]?.pageId).toBe("900");
});

it("copies the mirror's original blocks and picture targets locally without claiming another page", async () => {
  kit.addPage("500", "Chart", "", "201", [
    { type: "mediaSingle", attrs: { layout: "center" }, content: [{ type: "media", attrs: { type: "file", id: "file-rate.png", collection: "c", alt: "Rate" } }] },
  ]);
  kit.fake.attachments.set("500", ["rate.png"]);
  await kit.start();
  const from = "confluence/overview/plans/chart.md";
  const before = kit.fake.requests.length;
  const answer = await kit.ask("POST", "/api/mirror/copy", { path: from });
  expect(answer.body).toEqual({ path: "chart.md", leftOut: 0 });
  expect(kit.fake.requests).toHaveLength(before);
  const copy = (await sources.all())["chart.md"]!;
  expect(copy).toMatchObject({
    pageId: "500", hash: (await store.read("chart.md")).hash,
    source: { accountId: "me-1", title: "Chart", trail: ["7", "Overview", "Plans"], detached: true },
  });
  expect((await ordinary.all())["chart.md"]).toBeUndefined();
  const originals = await sources.originals(copy);
  expect(await changedPictures(store, originals)).toBe(false);
  const picture = /!\[Rate\]\(([^)]+)\)/.exec(await kit.read("chart.md"))![1]!;
  expect((await kit.ask("POST", "/api/rename", { from: "chart.md", to: "other/chart.md" })).status).toBe(200);
  expect((await sources.all())["other/chart.md"]?.hash).toBe((await store.read("other/chart.md")).hash);
  await kit.put(picture, "new picture");
  expect(await changedPictures(store, originals)).toBe(true);
  await ordinary.remove(from);
  expect(await sources.originals(copy)).toEqual(originals);
});

it("keeps both local copies intact when reimport cannot choose one safely", async () => {
  await kit.start();
  for (let i = 0; i < 2; i++) await kit.ask("POST", "/api/mirror/copy", { path: "confluence/overview/plans/refunds.md" });
  const before = await sources.all();
  kit.editPage("202", "changed");
  expect(await bring("202")).toMatchObject([{ result: "skipped" }]);
  expect(await sources.all()).toEqual(before);
  for (const path of Object.keys(before)) expect(await kit.read(path)).toContain("refund text");
});

it("does not make an original out of a new local page or a guessed link", async () => {
  await kit.start();
  await kit.put("confluence/unpublished.md", "# Unpublished\n");
  const path = "confluence/overview/plans/refunds.md";
  await ordinary.set(path, { ...(await ordinary.all())[path]!, isGuess: true });
  for (const from of ["confluence/unpublished.md", path]) {
    expect((await kit.ask("POST", "/api/mirror/copy", { path: from })).status).toBe(200);
  }
  expect(await sources.all()).toEqual({});
});
