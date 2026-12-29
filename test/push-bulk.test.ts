import { mkdir, rename, symlink, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { htmlToAdf } from "../src/confluence/adf.js";
import { ConfluenceClient } from "../src/confluence/client.js";
import { PageLinks } from "../src/confluence/links.js";
import { Publisher } from "../src/confluence/publish.js";
import { Pusher, type PushOptions, type PushProgress } from "../src/confluence/push.js";
import { DocStore } from "../src/server/store.js";
import { type Kit, kinds, openKit, SITE } from "./mirror-kit.js";

let kit: Kit;
let pusher: Pusher;
let links: PageLinks;
const selected: PushOptions = { spaceId: "7", canDraw: true, scope: "overview/plans" };
const whole: PushOptions = { ...selected, scope: null };
const inside = "overview/plans/refunds.md";
const outside = "overview/old-notes.md";
const toRoot = (path: string) => "confluence/" + path;
const file = (path: string) => join(kit.root, toRoot(path));
const edit = async (path: string) => kit.put(toRoot(path), (await kit.read(toRoot(path))) + "\n\nMy update.\n");
const put = async (path: string, text: string) => kit.put(toRoot(path), text);
const move = async (from: string, to: string) => {
  await mkdir(dirname(file(to)), { recursive: true });
  await rename(file(from), file(to));
};
const plan = async (options = selected) => (await pusher.plan(options)).steps;
const apply = async (options = selected) => pusher.apply((await pusher.plan(options)).approval, options);

beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);
beforeEach(async () => {
  kit = await openKit();
  await kit.start();
  const client = new ConfluenceClient({ site: SITE, email: "sam@example.com", token: "not-a-real-token" }, kit.fake.url, kit.fake.url, ({ hostname }) => hostname === "localhost");
  const store = await DocStore.open(join(kit.root, "confluence"));
  links = new PageLinks(store.root);
  pusher = new Pusher(client, SITE, store, links, new Publisher(client, await client.me(), SITE, store, links));
});
afterEach(() => kit.close());

describe("bulk sync in one selected folder", () => {
  it("does not fetch unchanged pages again for a clean selection", async () => {
    const before = kit.fake.requests.length;
    expect(await plan()).toEqual([]);
    expect(kit.fake.requests.slice(before).map(({ path }) => path).filter((path) => /\/pages\/\d+$/.test(path))).toEqual([]);
  });

  it("does not let an unreadable sibling outside the selection block a change", async () => {
    await writeFile(file(outside), new Uint8Array([0xff]));
    await edit(inside);
    expect(kinds((await apply()).done)).toEqual(["update Refunds"]);
    expect(kit.bodyOf("204")).toContain("old text");
  });

  it("handles its parent and children without touching a sibling, a prefix match or an outside deletion", async () => {
    await edit("overview/plans.md");
    await edit(inside);
    await edit("overview.md");
    await put("overview/plans-extra/new.md", "# Elsewhere\n");
    await put("overview/plans/nested.md", "# Nested\n");
    await unlink(file(outside));
    expect(kinds(await plan())).toEqual(["create Nested", "update Plans", "update Refunds"]);
    const result = await apply();
    expect(result.failed).toBeNull();
    expect(kit.byTitle("Nested")?.parentId).toBe("201");
    expect(kit.bodyOf("201")).toContain("My update.");
    expect(kit.bodyOf("202")).toContain("My update.");
    expect(kit.bodyOf("200")).not.toContain("My update.");
    expect(kit.fake.pages.has("204")).toBe(true);
    expect(kit.byTitle("Elsewhere")).toBeUndefined();
    const before = kit.writes();
    expect((await apply()).done).toEqual([]);
    expect(kit.writes()).toBe(before);
  });

  it("binds review to its folder even when two plans show exactly the same changes", async () => {
    await edit(inside);
    const { approval } = await pusher.plan(selected);
    await expect(pusher.apply(approval, whole)).rejects.toMatchObject({ code: "plan-changed" });
    await expect(pusher.apply(approval, { spaceId: "7", canDraw: true })).rejects.toMatchObject({ code: "plan-changed" });
    expect(kit.writes()).toBe(0);
  });

  it("rejects an unsafe folder", async () => {
    for (const scope of ["", "../overview", "/overview", "overview//plans", "overview/./plans", "overview/plans/", "overview\\plans", ".galley"]) {
      await expect(plan({ ...selected, scope }), scope).rejects.toMatchObject({ code: "invalid" });
    }
  });

  it("rejects a different space even for the whole mirror", async () => {
    await expect(plan({ ...whole, spaceId: "42" })).rejects.toMatchObject({ code: "wrong-space" });
  });

  it("skips a document that points at a sibling through a symlink", async () => {
    await symlink(file(outside), file("overview/plans/linked.md"));
    expect((await plan()).every(({ action }) => action === "blocked")).toBe(true);
    expect((await apply()).done).toEqual([]);
    expect(kit.writes()).toBe(0);
  });

  it("reports planning and application progress for the selected folder only", async () => {
    await edit(inside);
    const progress: PushProgress[] = [];
    const options = { ...selected, onProgress: (event: PushProgress) => progress.push(event) };
    await apply(options);
    const planning = progress.filter(({ phase }) => phase === "planning");
    const applying = progress.filter(({ phase }) => phase === "applying");
    expect(planning[0]).toMatchObject({ completed: 0, total: 3 });
    expect(planning.at(-1)).toMatchObject({ completed: 3, total: 3 });
    expect(planning.map(({ path }) => path)).not.toContain(outside);
    expect(applying.at(-1)).toMatchObject({ completed: 1, total: 1, path: inside });
  });

  it("keeps a mixed-space link whose file is gone", async () => {
    const existing = (await links.all())[inside]!;
    await links.set(inside, { ...existing, spaceId: "other" });
    await unlink(file(inside));
    expect((await apply()).done).toEqual([]);
    expect(kit.fake.pages.has("202")).toBe(true);
  });

  it("blocks a move rather than carrying an unknown child along", async () => {
    await move(inside, "overview/plans/payouts/refunds.md");
    kit.addPage("300", "New child", "New remote text", "202");
    expect(kinds(await plan())).toEqual(["blocked Refunds"]);
    expect((await apply()).done).toEqual([]);
    expect(kit.writes()).toBe(0);
  });

  it("blocks a move when a remote child is outside the chosen folder", async () => {
    await move(inside, "overview/plans/payouts/refunds.md");
    kit.movePage("204", "202");
    expect(kinds(await plan())).toEqual(["blocked Refunds"]);
    expect((await apply()).done).toEqual([]);
    expect(kit.writes()).toBe(0);
  });

  it("leaves conflicts for the reader when both sides move a doc", async () => {
    await move(inside, "overview/plans/payouts/refunds.md");
    kit.movePage("202", "204");
    const view = await kit.sync();
    expect(view.conflicts).toHaveLength(1);
    expect(kinds(await plan(whole))).toEqual(["blocked Refunds"]);
    expect((await apply(whole)).done).toEqual([]);
    expect(kit.writes()).toBe(0);
  });

  it("leaves an outside rename's page link where it was", async () => {
    await move(outside, "overview/next.md");
    await edit(inside);
    expect(kinds((await apply()).done)).toEqual(["update Refunds"]);
    expect((await links.all())[outside]?.pageId).toBe("204");
    expect((await links.all())["overview/next.md"]).toBeUndefined();
  });
});

describe("moving files without Galley", () => {
  it("keeps a guessed move blocked when the remote edit needs a decision", async () => {
    const target = "overview/plans/payouts/refunds.md";
    await move(inside, target);
    await edit(target);
    kit.editPage("202", "Somebody else's changes");
    expect(kinds(await plan())).toEqual(["blocked Refunds"]);
    expect((await apply()).done).toEqual([]);
    expect(kit.fake.pages.get("202")?.parentId).toBe("201");
    expect((await links.all())[inside]?.pageId).toBe("202");
    expect(kit.writes()).toBe(0);
  });

  it("keeps original IDs on a subtree moved under another page", async () => {
    await move("overview/plans.md", "overview/old-notes/plans.md");
    await move("overview/plans", "overview/old-notes/plans");
    expect(kinds((await apply(whole)).done)).toEqual(["move Plans"]);
    expect(kit.fake.pages.get("201")?.parentId).toBe("204");
    expect(kit.fake.pages.get("202")?.parentId).toBe("201");
    expect((await links.all())["overview/old-notes/plans/refunds.md"]?.pageId).toBe("202");
    expect(kit.fake.pages.size).toBe(5);
  });

  it.each([true, false])("does not take a page from another subtree after pull = %s", async (pull) => {
    await move(outside, "overview/plans/old-notes.md");
    if (pull) await kit.sync();
    expect(kinds(await plan())).toEqual(["blocked Old notes"]);
    expect((await apply()).done).toEqual([]);
    expect(kit.fake.pages.get("204")?.parentId).toBe("200");
    expect(kinds((await apply(whole)).done)).toEqual(["move Old notes"]);
  });

  it("keeps a page moved beyond the selection instead of deleting it", async () => {
    await move(inside, "overview/refunds.md");
    expect((await apply()).done).toEqual([]);
    expect(kit.fake.pages.get("202")?.parentId).toBe("201");
    expect((await links.all())[inside]?.pageId).toBe("202");
  });

  it("never chooses arbitrarily between two new copies of a missing file", async () => {
    const copied = await kit.read(toRoot(inside));
    await unlink(file(inside));
    await put("overview/plans/a.md", copied);
    await put("overview/plans/b.md", copied);
    expect((await plan()).every(({ action }) => action === "blocked")).toBe(true);
    expect((await apply()).done).toEqual([]);
    expect((await links.all())[inside]?.pageId).toBe("202");
    expect(kit.fake.pages.has("202")).toBe(true);
  });

  it("keeps the parent if a child was moved outside during a deletion", async () => {
    await move(inside, "overview/refunds.md");
    await unlink(file("overview/plans.md"));
    await unlink(file("overview/plans/payouts.md"));
    const planned = await plan();
    expect(planned.some(({ action, title }) => action === "delete" && title === "Plans")).toBe(false);
    await apply();
    expect(kit.fake.pages.has("201")).toBe(true);
  });
});

describe("the page tree changes without a version bump", () => {
  it("does not erase a page that left the selection before review", async () => {
    await unlink(file(inside));
    kit.movePage("202", "204");
    expect(kinds(await plan())).toEqual(["blocked Refunds"]);
    expect((await apply()).done).toEqual([]);
    expect(kit.writes()).toBe(0);
  });

  it("does not erase a page moved during the last check", async () => {
    await unlink(file(inside));
    const { approval } = await pusher.plan(selected);
    const first = { method: "GET", path: /202\/direct-children$/ };
    kit.fake.hooks.push({ ...first, change: () => {} }); // Comparing the plan.
    kit.fake.hooks.push({ ...first, change: () => kit.movePage("202", "204") });
    expect((await pusher.apply(approval, selected)).failed?.action).toBe("delete");
    expect(kit.fake.pages.get("202")?.parentId).toBe("204");
    expect(kit.writes()).toBe(0);
  });

  it("stops a later update whose page moved during an earlier one", async () => {
    await edit("overview/plans/payouts.md");
    await edit(inside);
    kit.fake.hooks.push({ method: "PUT", path: /pages\/203$/, change: () => kit.movePage("202", "204") });
    expect((await apply()).failed?.action).toBe("update");
    expect(kit.bodyOf("202")).not.toContain("My update.");
  });

  it("does not move a parent when an out-of-scope child appeared after review", async () => {
    await move(inside, "overview/plans/payouts/refunds.md");
    await put("overview/plans/early.md", "# Early\n");
    kit.fake.hooks.push({ method: "POST", path: /pages$/, change: () => kit.movePage("204", "202") });
    expect((await apply()).failed?.action).toBe("move");
    expect(kit.fake.pages.get("202")?.parentId).toBe("201");
  });
});
