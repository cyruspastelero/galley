import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { importPages, list, move, publish, push } from "../src/cli/confluence.js";
import { sync } from "../src/cli/sync.js";
import { htmlToAdf } from "../src/confluence/adf.js";
import type { MirrorView } from "../src/confluence/mirror.js";
import type { PushPlan } from "../src/confluence/push.js";
import { type Kit, openKit } from "./mirror-kit.js";

let kit: Kit;
let printed: string;
beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);
beforeEach(async () => {
  kit = await openKit();
  printed = "";
  vi.spyOn(process.stdout, "write").mockImplementation((text) => {
    printed += String(text);
    return true;
  });
});
afterEach(() => kit.close());

const REFUNDS = "confluence/overview/plans/refunds.md";
const output = async (work: () => Promise<void>): Promise<string> => {
  printed = "";
  await work();
  return printed;
};
const at = (path = ""): string => join(kit.root, path);
const flags = { on: false, off: false, site: undefined, isJson: false };
const syncJson = async (folder = at()): Promise<MirrorView> => (JSON.parse(await output(() => sync(folder, { ...flags, isJson: true }))) as { mirror: MirrorView }).mirror;
const PUSH = { space: undefined, apply: undefined, site: undefined, isJson: true };
const planOf = async (folder: string): Promise<PushPlan> => JSON.parse(await output(() => push(folder, PUSH))) as PushPlan;
const PUBLISH = { space: undefined, parent: undefined, page: undefined, overwrite: undefined, site: undefined, isJson: true };

describe("galley sync", () => {
  it("copies the space the first time, and later brings what changed", async () => {
    expect(await output(() => sync(at(), flags))).toContain('5 pages of "7" in confluence.');
    kit.editPage("202", "newer");
    expect(await syncJson()).toMatchObject({ folder: "confluence", isSynced: true, changes: [], conflicts: [] });
    expect(await kit.read(REFUNDS)).toContain("newer");
    expect(kit.writes()).toBe(0);
  });

  it("syncs the whole copy from a folder inside it, and makes no second one", async () => {
    await syncJson();
    kit.editPage("202", "newer");
    expect((await syncJson(at("confluence/overview"))).folder).toBe("confluence");
    expect(await kit.read(REFUNDS)).toContain("newer");
    expect(await kit.docs()).toHaveLength(5);
  });

  it("lists what is only here, and what needs a decision", async () => {
    await syncJson();
    await kit.edit(REFUNDS, "refund text", "mine");
    await kit.edit("confluence/overview/old-notes.md", "old text", "mine");
    kit.editPage("202", "theirs");
    const text = await output(() => sync(at(), flags));
    expect(text).toContain(`CONFLICT Refunds  (${REFUNDS})`);
    expect(text).toContain("edited   Old notes  (confluence/overview/old-notes.md)");
    expect(text).toContain("galley push");
  });

  it("can be turned off, which refuses everything until it is on again", async () => {
    await syncJson();
    expect(await output(() => sync(at(), { ...flags, off: true }))).toContain("is off");
    await expect(sync(at(), flags)).rejects.toMatchObject({ code: "unsynced" });
    await expect(push(at(), PUSH)).rejects.toMatchObject({ code: "unsynced" });
    await expect(publish(at(REFUNDS), PUBLISH)).rejects.toMatchObject({ code: "unsynced" });
    kit.editPage("202", "newer");
    await sync(at(), { ...flags, on: true });
    expect(await kit.read(REFUNDS)).toContain("newer");
    await expect(sync(at(), { ...flags, on: true, off: true })).rejects.toThrow("not both");
  });

  it("says when there is nothing to turn off", async () => {
    await expect(sync(at(), { ...flags, off: true })).rejects.toMatchObject({ code: "no-mirror" });
  });
});

describe("the other commands next to a copy", () => {
  beforeEach(async () => {
    await syncJson();
    await kit.put("local.md", "# Local\n\nx\n");
  });

  it("list says which view a doc is in", async () => {
    const { docs } = JSON.parse(await output(() => list(at(), true))) as { docs: { path: string; view: string; state: string }[] };
    expect(docs.find(({ path }) => path === "local.md")).toMatchObject({ view: "local", state: "not-published" });
    expect(docs.find(({ path }) => path === REFUNDS)).toMatchObject({ view: "confluence", state: "published" });
  });

  it.each(["", "confluence", "confluence/overview"])("push sends only the copy, from the folder '%s'", async (folder) => {
    await kit.edit(REFUNDS, "refund text", "mine");
    const plan = await planOf(at(folder));
    expect(plan.steps).toMatchObject([{ action: "update", path: REFUNDS }]);
    await push(at(folder), { ...PUSH, apply: plan.approval });
    expect(kit.bodyOf("202")).toContain("mine");
    expect(kit.byTitle("Local")).toBeUndefined();
  });

  it("push refuses a folder of local docs", async () => {
    await kit.put("team/a.md", "# A\n");
    await expect(push(at("team"), PUSH)).rejects.toMatchObject({ code: "local-only" });
    await expect(push(at(), { ...PUSH, space: "99" })).rejects.toBeInstanceOf(Error);
    expect(kit.writes()).toBe(0);
  });

  it("publish updates a page of the copy, and refuses a local doc", async () => {
    await kit.edit(REFUNDS, "refund text", "mine");
    await output(() => publish(at(REFUNDS), PUBLISH));
    expect(kit.bodyOf("202")).toContain("mine");
    await expect(publish(at("local.md"), PUBLISH)).rejects.toMatchObject({ code: "local-only" });
    await kit.put("confluence/overview/new.md", "# New\n");
    await expect(publish(at("confluence/overview/new.md"), PUBLISH)).rejects.toMatchObject({ code: "new-page" });
  });

  it("move refuses to take a page out", async () => {
    await expect(move(at(REFUNDS), at("refunds.md"), true)).rejects.toMatchObject({ code: "invalid" });
    await output(() => move(at("local.md"), at("confluence/overview/local.md"), true));
    expect((await planOf(at())).steps).toMatchObject([{ action: "create", title: "Local" }]);
  });

  it("import refuses the space that is here already, and the copy as a place for other pages", async () => {
    await expect(importPages(null, { into: at("again"), children: true, site: undefined, isJson: true })).rejects.toMatchObject({ code: "mirrored" });
    kit.addPage("900", "Team page", "team text");
    kit.fake.pages.get("900")!.spaceId = "99";
    const link = "https://acme.atlassian.net/wiki/spaces/99/pages/900";
    await expect(importPages(link, { into: at("confluence"), children: true, site: undefined, isJson: true })).rejects.toMatchObject({ code: "mirrored" });
    await output(() => importPages(link, { into: at("team"), children: true, site: undefined, isJson: true }));
    expect(await kit.read("team/team-page.md")).toContain("team text");
    await expect(publish(at("team/team-page.md"), PUBLISH)).rejects.toMatchObject({ code: "local-only" });
  });
});

it("list says nothing about views without a copy", async () => {
  await kit.put("local.md", "# Local\n");
  expect(JSON.parse(await output(() => list(at(), true))).docs[0]).not.toHaveProperty("view");
});
