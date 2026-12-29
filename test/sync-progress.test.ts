import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfluenceClient } from "../src/confluence/client.js";
import type { DocEvent } from "../src/core/types.js";
import { keyOf } from "./key-of.js";
import { type Kit, openKit } from "./mirror-kit.js";

let kit: Kit;
beforeEach(async () => {
  kit = await openKit();
});
afterEach(() => kit.close());

async function listen() {
  const server = kit.server();
  const response = await fetch(`${server.url}/api/events?key=${keyOf(server)}`);
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  return async () => {
    let text = "";
    const timeout = setTimeout(() => void reader.cancel(), 2_000);
    try {
      while (!text.includes('"progress":null')) {
        const { value, done } = await reader.read();
        if (done) break;
        text += value;
      }
    } finally {
      clearTimeout(timeout);
      await reader.cancel();
    }
    const events = text.split("\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)) as DocEvent);
    return events.filter((event) => event.type === "progress").map((event) => event.progress);
  };
}

it("does not show pages still being downloaded as empty folders", async () => {
  kit.fake.folders.set("300", { title: "Ready", parentId: "200" });
  const body = ConfluenceClient.prototype.body;
  let folders: Record<string, string> | undefined;
  vi.spyOn(ConfluenceClient.prototype, "body").mockImplementationOnce(async function (this: ConfluenceClient, id) {
    folders = (await kit.view()).folders;
    return body.call(this, id);
  });
  await kit.start();
  expect(Object.values(folders!)).toEqual(["Ready"]);
});

it("shows counts for each batch of a large space even before the total is known", async () => {
  kit.fake.settings.listSize = 2;
  kit.fake.folders.set("300", { title: "Archive", parentId: "200" });
  const progress = await listen();
  await kit.start();
  const events = await progress();
  const counts = (phase: string) => events.filter((step) => step?.phase === phase).map((step) => [step?.completed, step?.total]);
  expect(counts("listing")).toEqual([[0, 0], [2, 0], [4, 0], [5, 0]]);
  expect(counts("checking")).toEqual([[0, 0], [2, 0], [4, 0], [5, 0]]);
  expect(events.at(-1)).toBeNull();
});

it("reports only the pages being copied, including to a tab opened halfway through", async () => {
  await kit.start();
  kit.editPage("202", "one");
  kit.editPage("203", "two");
  const progress = await listen();
  const body = ConfluenceClient.prototype.body;
  let midway: Awaited<ReturnType<typeof listen>> | undefined;
  vi.spyOn(ConfluenceClient.prototype, "body").mockImplementationOnce(async function (this: ConfluenceClient, id) {
    midway = await listen();
    return body.call(this, id);
  });
  await kit.sync();
  const events = await progress();
  expect(events[0]).toMatchObject({ phase: "listing", total: 0 });
  for (const phase of ["reading", "saving"]) {
    const counts = events.filter((step) => step?.phase === phase).map((step) => [step?.completed, step?.total]);
    expect(counts).toEqual([[0, 2], [1, 2], [2, 2]]);
  }
  expect((await midway!())[0]).toMatchObject({ phase: "reading", completed: 0, total: 2 });
  expect(events.at(-1)).toBeNull();
});

it("drops the progress indicator on a failed sync and on a subsequent empty sync", async () => {
  await kit.start();
  const failed = await listen();
  kit.fake.failures.set("/wiki/api/v2/spaces/7", 403);
  await expect(kit.sync()).rejects.toThrow();
  expect(await failed()).toEqual([expect.objectContaining({ phase: "listing" }), null]);
  kit.fake.failures.clear();
  const empty = await listen();
  await kit.sync();
  const events = await empty();
  expect(events.at(-1)).toBeNull();
  expect(events.some((event) => event?.phase === "reading" || event?.phase === "saving")).toBe(false);
});
