import { writeFileSync } from "node:fs";
import { rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { htmlToAdf } from "../src/confluence/adf.js";
import { hashText } from "../src/core/parse.js";
import { kinds, type Kit, openKit } from "./mirror-kit.js";

let kit: Kit;
const refunds = "confluence/overview/plans/refunds.md";
const payouts = "confluence/overview/plans/payouts.md";
const notes = "confluence/overview/old-notes.md";
const writes = () => kit.fake.requests.filter(({ method }) => method !== "GET").map(({ method, path }) => method + " " + path);

beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);
beforeEach(async () => {
  kit = await openKit();
  await kit.start();
});
afterEach(() => kit.close());

async function expectNoWrites(approval: string) {
  const result = await kit.ask("POST", "/api/confluence/push", { approval, pictures: {} });
  expect(result.body.code).toBe("plan-changed");
  expect(writes()).toEqual([]);
}

describe("an update stays on the page that was approved", () => {
  beforeEach(async () => {
    await kit.edit(refunds, "refund text", "My change");
    await kit.edit(payouts, "payout text", "Also mine");
  });

  it("spots a remote deletion before the first write", async () => {
    const { approval } = await kit.plan();
    kit.deletePage("202");
    await expectNoWrites(approval);
  });

  it("does not recreate a page trashed during another update", async () => {
    expect(kinds((await kit.plan()).steps)).toEqual(["update Payouts", "update Refunds"]);
    kit.fake.hooks.push({ method: "PUT", path: /pages\/203$/, change: () => kit.deletePage("202") });
    const result = await kit.push();
    expect(writes()).toEqual(["PUT /wiki/api/v2/pages/203"]);
    expect(result.failed?.action).toBe("update");
    expect(kit.byTitle("Refunds")).toBeUndefined();
  });
});

describe("a file that comes back keeps its page", () => {
  let original: string;
  beforeEach(async () => {
    original = await kit.read(notes);
    await unlink(join(kit.root, notes));
    await kit.edit(refunds, "refund text", "My change");
  });

  it("spots a local restore before the first write", async () => {
    const { approval } = await kit.plan();
    await kit.put(notes, original);
    await expectNoWrites(approval);
  });

  it.each([["PUT", /pages\/202$/], ["GET", /204\/direct-children$/]] as const)("checks the disk again after an earlier %s", async (method, path) => {
    const plan = await kit.plan();
    expect(kinds(plan.steps)).toEqual(["update Refunds", "delete Old notes"]);
    const restore = () => writeFileSync(join(kit.root, notes), original);
    if (method === "GET") kit.fake.hooks.push({ method, path, change: () => {} }); // Checking the plan first.
    kit.fake.hooks.push({ method, path, change: restore });
    const result = await kit.ask<{ failed?: { action: string } }>("POST", "/api/confluence/push", { approval: plan.approval, pictures: {} });
    expect(writes()).toEqual(["PUT /wiki/api/v2/pages/202"]);
    expect(kit.fake.pages.has("204")).toBe(true);
    expect(result.body.failed?.action).toBe("delete");
  });
});

describe("recognising a file renamed and edited outside Galley", () => {
  const path = "confluence/overview/work.md";
  let original: string;
  beforeEach(async () => {
    original = await kit.read(notes);
    await rename(join(kit.root, notes), join(kit.root, path));
    await kit.put(path, original + "\n\n![Diagram](missing.png)\n");
    await kit.edit(refunds, "refund text", "different");
  });

  async function publish() {
    await kit.put(path, original + "\n\nNew local additions.\n");
    const baseHash = hashText(await kit.read(path));
    return kit.ask("POST", "/api/confluence/publish", { path, baseHash });
  }

  it("asks before taking over the old page", async () => {
    expect(await publish()).toMatchObject({ status: 409, body: { code: "would-lose-content" } });
  });

  it("keeps asking when an unrelated change went through and this one was blocked", async () => {
    expect(kinds((await kit.plan()).steps)).toEqual(["update Refunds", "blocked Old notes"]);
    expect(kinds((await kit.push()).done)).toEqual(["update Refunds"]);
    expect(await publish()).toMatchObject({ status: 409, body: { code: "would-lose-content" } });
  });
});

describe("a picture changes but the Markdown does not", () => {
  const image = "confluence/overview/diagram.svg";
  const writeImage = (label: string) => kit.put(image, '<svg xmlns="http://www.w3.org/2000/svg"><text>' + label + "</text></svg>");
  beforeEach(async () => {
    await writeImage("Before");
    await kit.edit(notes, "old text", "![Diagram](diagram.svg)");
    expect((await kit.push()).failed).toBeNull();
    expect(kinds((await kit.plan()).steps)).toEqual([]);
    kit.fake.requests.length = 0;
    await writeImage("After");
  });

  it("sends only the changed page, once", async () => {
    expect(kinds((await kit.plan()).steps)).toEqual(["update Old notes"]);
    expect(kinds((await kit.push()).done)).toEqual(["update Old notes"]);
    expect(writes().filter((path) => path.endsWith("/child/attachment"))).toHaveLength(1);
    expect(kinds((await kit.plan()).steps)).toEqual([]);
  });

  it("asks for a new review when the picture changes again", async () => {
    const { approval } = await kit.plan();
    await writeImage("An unreviewed revision");
    await expectNoWrites(approval);
  });

  it("rejects a picture changed while its page is being prepared", async () => {
    const { approval } = await kit.plan();
    const change = () => writeFileSync(join(kit.root, image), "Different content");
    const path = /pages\/204$/;
    for (let reads = 0; reads < 2; reads++) kit.fake.hooks.push({ method: "GET", path, change: () => {} });
    kit.fake.hooks.push({ method: "GET", path, change });
    const result = await kit.ask<{ failed?: { action: string } }>("POST", "/api/confluence/push", { approval, pictures: {} });
    expect(result.body.failed?.action).toBe("update");
    expect(writes()).toEqual([]);
  });
});

it("makes a new index page before any children that sort ahead of it", async () => {
  await kit.put("confluence/overview/team/index.md", "# Team\n");
  await kit.put("confluence/overview/team/a.md", "# A person\n");
  expect(kinds((await kit.push()).done)).toEqual(["create Team", "create A person"]);
  expect(kit.byTitle("A person")?.parentId).toBe(kit.byTitle("Team")?.id);
});

it("stops when a parent disappears while the first page is being created", async () => {
  await kit.put("confluence/overview/a.md", "# A person\n");
  await kit.put("confluence/overview/plans/b.md", "# Another person\n");
  kit.fake.hooks.push({ method: "POST", path: /pages$/, change: () => kit.deletePage("201") });
  const result = await kit.push();
  expect(result.failed?.title).toBe("Another person");
  expect(kit.byTitle("Another person")).toBeUndefined();
});
