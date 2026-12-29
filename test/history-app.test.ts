import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Block, Doc, DocVersion } from "../src/core/types.js";
import { History } from "../src/server/history.js";
import { keyOf } from "./key-of.js";
import { kinds, type Kit, openKit } from "./mirror-kit.js";

let kit: Kit;
beforeEach(async () => void (kit = await openKit()));
afterEach(() => kit.close());

const versions = async (path: string): Promise<DocVersion[]> => (await kit.ask<{ versions: DocVersion[] }>("GET", `/api/history?path=${encodeURIComponent(path)}`)).body.versions;
const what = async (path: string): Promise<string[]> => (await versions(path)).map((version) => version.what);
const doc = async (path: string): Promise<Doc> => (await kit.ask<Doc>("GET", `/api/doc?path=${encodeURIComponent(path)}`)).body;
const PAGE = "confluence/overview/plans/refunds.md";

it("notes what is there when the app opens, and each change on disk", async () => {
  await kit.put("a.md", "# A\n\nfirst agent\n");
  await kit.reopen();
  // Reading the API would itself save a version. Wait for the startup scan to finish its write.
  const history = new History(kit.root);
  await vi.waitFor(async () => expect(await history.versions(join(kit.root, "a.md"))).toHaveLength(1), { timeout: 10_000 });
  expect(await readFile(join(kit.root, ".galley/history/.gitignore"), "utf8")).toBe("*\n");
  await kit.put("a.md", "# A\n\nsecond agent\n");
  await vi.waitFor(async () => expect(await what("a.md")).toEqual(["Changed on disk", "First seen by Galley"]), { timeout: 10_000 });
});

it("shows a version with the blocks of the one before", async () => {
  await kit.put("a.md", "# A\n\none <script>alert(1)</script>\n");
  await versions("a.md");
  await kit.put("a.md", "# A\n\ntwo\n");
  const [now, first] = await versions("a.md");
  const { body } = await kit.ask<{ doc: Doc; before: Block[] | null }>("GET", `/api/history/version?path=a.md&id=${now!.id}`);
  expect(body.doc.markdown).toContain("two");
  expect(body.before!.map(({ key }) => key)[0]).toBe(body.doc.blocks[0]!.key);
  expect(JSON.stringify(body.before)).not.toContain("<script>");
  expect((await kit.ask<{ before: null }>("GET", `/api/history/version?path=a.md&id=${first!.id}`)).body.before).toBeNull();
  expect((await kit.ask("GET", "/api/history/version?path=a.md&id=../../x")).status).toBe(404);
  expect((await kit.ask("GET", "/api/history?path=../x.md")).status).toBe(400);
});

it("says what a sync brought, and a restore is an edit that waits in the review", async () => {
  await kit.start();
  const old = await kit.read(PAGE);
  kit.editPage("202", "new refund text");
  await kit.sync();
  expect(await what(PAGE)).toEqual(["Synced from Confluence", "Synced from Confluence"]);
  const [, first] = await versions(PAGE);
  const sent = kit.fake.requests.length;
  const answer = await kit.ask<Doc>("POST", "/api/history/restore", { path: PAGE, id: first!.id, baseHash: (await doc(PAGE)).hash });
  expect(answer.body.markdown).toBe(old);
  expect(kit.fake.requests.length).toBe(sent);
  expect(kinds((await kit.view()).changes)).toEqual(["edited Refunds"]);
  expect(kinds((await kit.plan()).steps)).toEqual(["update Refunds"]);
});

it("keeps the edits that Confluence's version replaces in a conflict", async () => {
  await kit.start();
  await kit.edit(PAGE, "refund text", "my refund text");
  kit.editPage("202", "their refund text");
  await kit.sync();
  await kit.resolve(PAGE);
  const all = await versions(PAGE);
  expect(all[0]!.what).toBe("Synced from Confluence");
  const mine = await kit.ask<{ doc: Doc }>("GET", `/api/history/version?path=${PAGE}&id=${all[1]!.id}`);
  expect(mine.body.doc.markdown).toContain("my refund text");
});

it("a doc from the trash comes back as the same page", async () => {
  await kit.start();
  await kit.ask("POST", "/api/trash", { path: PAGE });
  const [newest] = await versions(PAGE);
  expect(newest!.what).toBe("Moved to the trash");
  await kit.put(PAGE, (await kit.ask<{ doc: Doc }>("GET", `/api/history/version?path=${PAGE}&id=${newest!.id}`)).body.doc.markdown);
  expect(kinds((await kit.plan()).steps)).toEqual([]);
});

it("never becomes a doc, a change to send or a page", async () => {
  await kit.start();
  await kit.edit(PAGE, "refund text", "other text");
  await versions(PAGE);
  expect((await kit.docs()).some((path) => path.includes("history"))).toBe(false);
  expect(kinds((await kit.view()).changes)).toEqual(["edited Refunds"]);
  expect((await kit.push()).done).toHaveLength(1);
});

it("follows a doc to another place in the app, with the docs under it", async () => {
  await kit.put("plans.md", "# Plans\n");
  await kit.put("plans/a.md", "# A\n");
  await versions("plans/a.md");
  await kit.ask("POST", "/api/rename", { from: "plans.md", to: "old/plans.md" });
  expect(await what("old/plans/a.md")).toEqual(["Moved here from plans/a.md", "First seen by Galley"]);
});

it("refuses a restore when the doc changed since", async () => {
  await kit.put("a.md", "one\n");
  const [first] = await versions("a.md");
  const { hash } = await doc("a.md");
  await kit.put("a.md", "two\n");
  const answer = await kit.ask<{ current: Doc }>("POST", "/api/history/restore", { path: "a.md", id: first!.id, baseHash: hash });
  expect(answer.status).toBe(409);
  expect(answer.body.current.markdown).toBe("two\n");
});

it("tells every open page that old versions cannot be kept, and saves all the same", async () => {
  await kit.put("a.md", "one\n");
  await rm(join(kit.root, ".galley"), { recursive: true, force: true });
  await kit.reopen(await emptyFolder());
  await writeFile(join(await emptyFolder(), ".galley"), "in the way");
  await kit.put("other/a.md", "one\n");
  const { hash } = await doc("a.md");
  expect((await kit.ask("PUT", "/api/doc", { path: "a.md", markdown: "two\n", baseHash: hash })).status).toBe(200);
  const stream = await fetch(`${kit.server().url}/api/events?key=${keyOf(kit.server())}`);
  const reader = stream.body!.getReader();
  let told = "";
  while (!told.includes('"history"')) told += new TextDecoder().decode((await reader.read()).value);
  await reader.cancel();
  expect(told).toContain("Saving still works");
});

async function emptyFolder(): Promise<string> {
  const folder = join(kit.root, "other");
  await mkdir(folder, { recursive: true });
  return folder;
}
