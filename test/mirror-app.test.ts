import { readFile, writeFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Kit, openKit } from "./mirror-kit.js";

let kit: Kit;
beforeEach(async () => {
  kit = await openKit();
  await kit.start();
});
afterEach(() => kit.close());

describe("when Confluence no longer accepts the token", () => {
  const ME = "/wiki/rest/api/user/current";
  const SPACE = "/wiki/api/v2/spaces/7";

  it("says that connecting again is what helps", async () => {
    kit.fake.failures.set(SPACE, 401);
    expect((await kit.ask("POST", "/api/mirror/sync", {})).body).toMatchObject({ code: "not-connected", error: expect.stringContaining("Connect again") });
    expect(await kit.view()).toMatchObject({ errorCode: "not-connected" });
  });

  it("does not go on saying that it is connected", async () => {
    kit.fake.failures.set(SPACE, 401);
    kit.fake.failures.set(ME, 401);
    await kit.ask("POST", "/api/mirror/sync", {});
    expect((await kit.ask("GET", "/api/confluence")).body).toMatchObject({ code: "not-connected" });
  });

  it("uses the new token without a restart, also when it was given on the command line", async () => {
    kit.fake.failures.set(SPACE, 401);
    await kit.ask("POST", "/api/mirror/sync", {});
    kit.fake.failures.clear();
    const asked = (): number => kit.fake.requests.filter(({ path }) => path === ME).length;
    const before = asked();
    expect((await kit.ask("POST", "/api/mirror/sync", {})).status).toBe(200);
    expect(asked()).toBeGreaterThan(before);
  });
});

it("says which page each doc is, so the app can follow one that moves", async () => {
  expect((await kit.view()).pageIds).toMatchObject({ "confluence/overview/plans/refunds.md": "202" });
  kit.movePage("202", "204");
  const { pageIds } = await kit.sync();
  expect(pageIds["confluence/overview/old-notes/refunds.md"]).toBe("202");
  expect(pageIds).not.toHaveProperty("confluence/overview/plans/refunds.md");
});

it("reports a folder ID independently of the page beneath it", async () => {
  kit.fake.folders.set("305", { title: "Portfolio", parentId: "200", type: "folder" });
  kit.addPage("306", "Project", "notes", "305");
  const mirror = await kit.sync();
  expect(mirror.folderIds).toMatchObject({ "confluence/overview/portfolio": "305" });
  expect(mirror.pageIds).toMatchObject({ "confluence/overview/portfolio/project.md": "306" });
});

it("says when a conflict is about the place of a page, and a push settles it", async () => {
  await kit.ask("POST", "/api/rename", { from: "confluence/overview/plans/refunds.md", to: "confluence/overview/refunds.md" });
  kit.movePage("202", "204");
  expect((await kit.sync()).conflicts).toMatchObject([{ path: "confluence/overview/refunds.md", isMoved: true }]);
  expect((await kit.push()).done).toMatchObject([{ action: "move", title: "Refunds" }]);
  expect(await kit.view()).toMatchObject({ conflicts: [], changes: [] });
  expect(kit.fake.pages.get("202")?.parentId).toBe("200");
});

it("names a macro that a push takes off its page, because the plan is where the reader says yes", async () => {
  const macro = { type: "extension", attrs: { extensionType: "com.atlassian.confluence.macro.core", extensionKey: "drawio", parameters: {} } };
  const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
  kit.addPage("205", "Orders", "", "200", [p("before"), macro, p("after")]);
  await kit.sync();
  const steps = async () => (await kit.ask<{ steps: { action: string; notes: string[] }[] }>("GET", "/api/confluence/push")).body.steps;
  await kit.edit("confluence/overview/orders.md", "before", "Before it");
  expect(await steps()).toMatchObject([{ action: "update", notes: [] }]);
  await kit.push();
  await kit.edit("confluence/overview/orders.md", "{kept:drawio macro}\n\n", "");
  expect(await steps()).toMatchObject([{ action: "update", notes: ["Takes off the page: drawio macro."] }]);
});

it("tells an open app that the command line finished a sync", async () => {
  const { url, link } = kit.server();
  const response = await fetch(`${url}/api/events?key=${new URL(link).hash.slice("#key=".length)}`);
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  try {
    // The command line is another process, so all that this one sees is the file it writes.
    const settings = await readFile(kit.settingsFile, "utf8");
    await writeFile(kit.settingsFile, `${settings}\n`);
    let heard = "";
    const late = new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`Heard only: ${heard}`)), 4_000));
    while (!heard.includes('"type":"mirror"')) heard += (await Promise.race([reader.read(), late])).value ?? "";
  } finally {
    await reader.cancel();
  }
});
