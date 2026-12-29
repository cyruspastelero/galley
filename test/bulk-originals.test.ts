import { readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type PageLink, PageLinks } from "../src/confluence/links.js";
import { Mirrors } from "../src/confluence/mirrors.js";
import { hashText } from "../src/core/parse.js";
import { DocStore } from "../src/server/store.js";
import { keyOf } from "./key-of.js";
import { type Kit, openKit, SITE } from "./mirror-kit.js";

interface Copy {
  path: string;
  title: string;
  hash: string;
  source: { key: string; pageId: string; site: string; version: number };
}
interface Review {
  copies: Copy[];
  problems: { path: string; reason: string }[];
  unchanged: number;
}

let kit: Kit;
const prefix = "/api/confluence/";
const endpoint = prefix + "originals";
const refunds = "plans/refunds.md";
const payouts = "plans/payouts.md";
const discover = (folder = "plans/") => kit.ask<Review>("GET", endpoint + "?folder=" + encodeURIComponent(folder));
const bring = async (id = "201") => {
  const result = await kit.ask("POST", prefix + "import", { page: `https://${SITE}/wiki/pages/${id}` });
  expect(result.status, result.body.error).toBe(200);
};

beforeEach(async () => { kit = await openKit(); });
afterEach(() => kit.close());

function stream(folder = "plans/") {
  const server = kit.server();
  return fetch(server.url + endpoint + "?folder=" + encodeURIComponent(folder), {
    headers: { "x-galley": keyOf(server), accept: "application/x-ndjson" },
  });
}

it("counts the linked local copies in this folder before returning the same review as a normal request", async () => {
  await bring();
  await kit.put("plans/me.md", "# Unlinked");
  await kit.edit(refunds, "refund text", "edited here");
  const before = kit.fake.requests.length;
  const response = await stream();
  expect(response.headers.get("content-type")).toContain("application/x-ndjson");
  expect(response.headers.get("cache-control")).toBe("no-store");
  const frames = (await response.text()).trimEnd().split("\n").map((line) => JSON.parse(line));
  expect(frames).toEqual([
    { completed: 0, total: 2, path: payouts },
    { completed: 1, total: 2, path: refunds },
    (await discover()).body,
  ]);
  expect(kit.fake.requests).toHaveLength(before);
});

it("rejects a bad folder before starting progress and finishes a folder without linked copies", async () => {
  await kit.put("empty/notes.md", "# Notes");
  const invalid = await stream("../");
  expect(invalid.status).toBe(400);
  expect(invalid.headers.get("content-type")).toContain("application/json");
  const empty = await stream("empty/");
  expect(await empty.json()).toEqual({ copies: [], problems: [], unchanged: 0 });
});

it("shows a slow middle file even if the preceding copy finished immediately", async () => {
  kit.addPage("350", "Quarterly", "quarterly summary", "201");
  await bring();
  const read = DocStore.prototype.readFile;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  vi.spyOn(DocStore.prototype, "readFile").mockImplementation(async function (this: DocStore, path) {
    if (path === "plans/quarterly.md") await pending;
    return read.call(this, path);
  });
  let received = "";
  const scan = stream().then(async (response) => {
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      received += value;
    }
  });
  try {
    await vi.waitFor(() => expect(received).toContain("plans/quarterly.md"), { timeout: 3000 });
    expect(received).not.toContain(refunds);
  } finally {
    release();
    await scan;
  }
  expect(received).toContain(refunds);
});

it("lists only changed originals beneath the requested folder, offline and in one pass over the records", async () => {
  kit.addPage("350", "Details", "old details", "202");
  await bring();
  await bring("204");
  await kit.edit("plans.md", "all plans", "outside the folder");
  await kit.edit("old-notes.md", "old text", "a sibling");
  await kit.edit(refunds, "Refunds", "New heading");
  await kit.edit("plans/refunds/details.md", "old details", "new details");
  await kit.put("plans/manual.md", "# Mine\n\nhttps://" + SITE + "/wiki/pages/204");
  await kit.put("plans-extra/unrelated.md", "another doc");
  const sources = new PageLinks(kit.root, "sources");
  const { source, ...ordinary } = (await sources.all())[refunds]!;
  await new PageLinks(kit.root).set("plans/manual.md", { ...ordinary, pageId: "400" });
  const single = await kit.ask<{ source: Copy["source"] }>("GET", prefix + "page?path=" + encodeURIComponent(refunds));
  const records = vi.spyOn(PageLinks.prototype, "all");
  const mirrors = vi.spyOn(Mirrors.prototype, "all");
  const before = kit.fake.requests.length;
  const result = await discover();
  expect(result.status).toBe(200);
  expect(result.body.unchanged).toBe(1);
  expect(result.body.problems).toEqual([]);
  expect(result.body.copies.map(({ path }) => path).sort()).toEqual([refunds, "plans/refunds/details.md"]);
  expect(result.body.copies.find(({ path }) => path === refunds)).toEqual({
    path: refunds, title: "New heading", hash: hashText(await kit.read(refunds)), source: single.body.source,
  });
  expect(JSON.stringify(result.body)).not.toContain(source!.accountId);
  expect(JSON.stringify(result.body)).not.toContain(kit.root);
  expect(records).toHaveBeenCalledTimes(1);
  expect(mirrors).toHaveBeenCalledTimes(1);
  expect(kit.fake.requests.length).toBe(before);
  expect((await discover("plans-extra/")).body).toEqual({ copies: [], problems: [], unchanged: 0 });
});

it("counts edits to an imported picture even when the Markdown did not change", async () => {
  kit.fake.attachments.set("202", ["chart.png"]);
  kit.fake.pages.get("202")!.body.content.push({ type: "mediaSingle", content: [
    { type: "media", attrs: { type: "file", id: "file-chart.png", collection: "c", alt: "Chart" } },
  ] });
  await bring();
  const before = kit.fake.requests.length;
  expect((await discover()).body).toEqual({ copies: [], problems: [], unchanged: 2 });
  const assets = join(kit.root, "plans/assets");
  await writeFile(join(assets, (await readdir(assets))[0]!), "edited picture");
  expect((await discover()).body).toMatchObject({ copies: [{ path: refunds }], problems: [], unchanged: 1 });
  expect(kit.fake.requests.length).toBe(before);
});

it("requires exactly one real, nonempty folder outside Confluence mirrors", async () => {
  await kit.start();
  await kit.put("plans/draft.md", "# Draft");
  await symlink(join(kit.root, "plans"), join(kit.root, "shortcut"), "junction");
  const before = kit.fake.requests.length;
  for (const folder of ["", "/", "/plans/", "plans", "plans//", "plans/../", "plans/./", ".galley/", "node_modules/", "C:/docs/",
    "plans\\folder/", "plans/draft.md/", "shortcut/", "confluence/", "confluence/overview/", "missing/"]) {
    const { status } = await discover(folder);
    expect([400, 404, 409], folder).toContain(status);
  }
  for (const query of ["", "?folder=plans/&folder=other/", "?folder=plans/&pageId=202", "?folder=plans/&mode=replace"]) {
    expect((await kit.ask("GET", endpoint + query)).status).toBe(400);
  }
  expect((await kit.ask("POST", endpoint, { folder: "plans/" })).status).toBe(404);
  expect(kit.fake.requests.length).toBe(before);
});

it("reports missing, redirected, unreadable and stale copies without losing a good row", async () => {
  await bring();
  await kit.edit(payouts, "payout text", "my change");
  const links = new PageLinks(kit.root, "inclusive");
  const base = (await links.all())[refunds]!;
  const record = async (path: string, pageId: string, changes: Partial<PageLink> = {}) => {
    await links.set(path, { ...base, pageId, url: `https://${SITE}/wiki/pages/${pageId}`, ...changes });
  };
  await rm(join(kit.root, refunds));
  await kit.put("other/some.md", "# Outside");
  await symlink(join(kit.root, "other"), join(kit.root, "plans/link"), "junction");
  await record("plans/link/some.md", "500");
  await writeFile(join(kit.root, "plans/damaged.md"), new Uint8Array([255]));
  await record("plans/damaged.md", "501");
  await kit.put("plans/wrong.md", "# Wrong destination");
  await record("plans/wrong.md", "502", { url: base.url });
  await kit.put("plans/guess.md", "# Unverified");
  await record("plans/guess.md", "503", { isGuess: true });
  await kit.put("plans/bad-title.md", "# Bad source");
  await record("plans/bad-title.md", "504", { source: { ...base.source!, title: "" } });
  await kit.put("plans/ambiguous.md", "# Wrong page");
  await record("plans/ambiguous.md", "505", { url: `https://${SITE}/wiki/pages/505?pageId=999` });
  await kit.put("plans/legacy.md", "# Missing saved picture reference");
  await record("plans/legacy.md", "506", { hasPictures: true, originals: "0".repeat(64) });
  const before = kit.fake.requests.length;
  const { body } = await discover();
  expect(body.copies).toMatchObject([{ path: payouts }]);
  expect(body.problems.map(({ path }) => path).sort()).toEqual([
    "plans/ambiguous.md", "plans/bad-title.md", "plans/damaged.md", "plans/guess.md", "plans/legacy.md", "plans/link/some.md", refunds, "plans/wrong.md",
  ]);
  expect(body.problems.every(({ reason }) => !!reason)).toBe(true);
  expect(kit.fake.requests.length).toBe(before);
});

it("skips both copies of the same original and every pending replacement, including its new page", async () => {
  await bring();
  await kit.edit(refunds, "refund text", "first draft");
  const links = new PageLinks(kit.root, "inclusive");
  const all = await links.all();
  const duplicate = "plans/other.md";
  await kit.put(duplicate, "# Other draft");
  await links.set(duplicate, all[refunds]!);
  const old = all[payouts]!;
  const replacement = { from: old.pageId, fromUrl: old.url, to: "550", version: old.version, temporary: "Temporary", title: "Payouts" };
  await links.set(payouts, { ...old, replacement });
  const pending = "plans/handoff.md";
  await kit.put(pending, "# Pending");
  await links.set(pending, { ...old, pageId: "550", url: `https://${SITE}/wiki/pages/550` });
  const before = kit.fake.requests.length;
  const { body } = await discover();
  expect(body.copies).toEqual([]);
  expect(body.problems).toHaveLength(4);
  for (const path of [refunds, duplicate]) expect(body.problems.find((item) => item.path === path)?.reason).toMatch(/same|another|multiple/i);
  for (const path of [payouts, pending]) expect(body.problems.find((item) => item.path === path)?.reason).toMatch(/replacement/i);
  expect(kit.fake.requests.length).toBe(before);
});

it("keeps a mirrored copy in My docs separate from the live personal space", async () => {
  await kit.start();
  await bring();
  await kit.edit(refunds, "refund text", "my change");
  const mirrors = new Mirrors();
  const record = await mirrors.of(kit.root);
  await mirrors.change(join(kit.root, "plans"), () => record);
  const hidden = "plans/confluence/another.md";
  await kit.put(hidden, "# Other workspace's mirror");
  const links = new PageLinks(kit.root, "inclusive");
  await links.set(hidden, (await links.all())[refunds]!);
  const before = kit.fake.requests.length;
  expect((await discover()).body).toMatchObject({ copies: [{ path: refunds }], unchanged: 1, problems: [] });
  expect((await discover("plans/confluence/")).status).toBe(400);
  expect(kit.fake.requests.length).toBe(before);
});

it("requires a fresh local choice when a copy changed after discovery, before contacting Confluence", async () => {
  await bring();
  await kit.edit(refunds, "refund text", "my change");
  const { source } = (await discover()).body.copies[0]!;
  await kit.edit(refunds, "my change", "later edit");
  const query = new URLSearchParams({ path: refunds, sourceKey: source.key, mode: "update" });
  const before = kit.fake.requests.length;
  expect((await kit.ask("GET", prefix + "compare?" + query)).body.code).toBe("source-changed");
  expect(kit.fake.requests.length).toBe(before);
});

it("uses the single reviewed update for each exact team page and never grants blanket overwrite", async () => {
  for (const page of kit.fake.pages.values()) page.spaceId = "8";
  await bring();
  await kit.edit(refunds, "refund text", "edit one");
  await kit.edit(payouts, "payout text", "edit two");
  const result = await discover();
  expect(result.body.copies).toHaveLength(2);
  const review = async ({ path, hash, source }: Copy) => {
    const query = new URLSearchParams({ path, sourceKey: source.key, mode: "update" });
    const compared = await kit.ask<{ approval: string }>("GET", prefix + "compare?" + query);
    expect(compared.status, compared.body.error).toBe(200);
    return { path, sourceKey: source.key, baseHash: hash, comparison: compared.body.approval, pictures: {} };
  };
  const send = (body: object) => kit.ask("POST", prefix + "original", body);
  const first = result.body.copies.find(({ path }) => path === refunds)!;
  const second = result.body.copies.find(({ path }) => path === payouts)!;
  const before = await review(first);
  kit.editPage("202", "someone else changed this");
  expect((await send(before)).body.code).toBe("plan-changed");
  expect((await send(await review(first))).body.code).toBe("edited-in-confluence");
  const next = await review(second);
  expect((await send({ ...next, pageId: "202" })).status).toBe(400);
  expect((await send({ ...next, comparison: before.comparison })).status).toBe(409);
  expect(kit.writes()).toBe(0);
  expect((await send(next)).status).toBe(200);
  const writes = kit.fake.requests.filter(({ method }) => method !== "GET").map(({ method, path }) => [method, path]);
  expect(writes).toEqual([["PUT", "/wiki/api/v2/pages/203"]]);
  expect(kit.bodyOf("202")).toContain("someone else changed this");
  expect(kit.bodyOf("203")).toContain("edit two");
  expect((await discover()).body).toMatchObject({ copies: [{ path: refunds }], unchanged: 1 });
});
