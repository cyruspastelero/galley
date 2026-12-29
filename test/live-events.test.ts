import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LiveEdit } from "../src/core/live.js";
import type { DocEvent } from "../src/core/types.js";
import { finishLiveEdit, startLiveEdit, updateLiveEdit } from "../src/server/live.js";
import { type RunningServer, startServer, workspaceId } from "../src/server/server.js";
import { keyOf } from "./key-of.js";

const path = "Plans/Team #2.md";
let home: string;
let root: string;
let server: RunningServer;
let address: string;
const disconnect: (() => Promise<void>)[] = [];

beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "galley-live-events-")));
  vi.stubEnv("XDG_CONFIG_HOME", join(home, ".config"));
  root = join(home, "docs");
  await mkdir(join(root, "Plans"), { recursive: true });
  await writeFile(join(root, path), "# Private notes\nText belongs in the file.\n");
  server = await startServer(root, 0);
  address = `${server.url}/api/events?key=${keyOf(server)}`;
});

async function closeStreams() {
  for (const stop of disconnect.splice(0)) await stop();
}

afterEach(async () => {
  vi.restoreAllMocks();
  await closeStreams();
  await server.close();
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

async function listen(url = `${address}&workspace=${workspaceId(root)}`) {
  const response = await fetch(url);
  expect(response.status).toBe(200);
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  disconnect.push(() => reader.cancel());
  let text = "";
  return async (): Promise<DocEvent> => {
    const timeout = setTimeout(() => void reader.cancel(), 3_000);
    try {
      for (;;) {
        const end = text.indexOf("\n\n");
        if (end < 0) {
          const { done, value } = await reader.read();
          if (done) throw new Error("No event arrived before the stream closed.");
          text += value;
          continue;
        }
        const frame = text.slice(0, end);
        text = text.slice(end + 2);
        if (frame.startsWith("data: ")) return JSON.parse(frame.slice(6)) as DocEvent;
      }
    } finally {
      clearTimeout(timeout);
    }
  };
}

const snapshot = (...activity: LiveEdit[]) => ({ type: "activity", path: "", activity });

it("sends just this workspace’s live reports on connect and reconnect, without repeating them to other tabs", async () => {
  const file = join(root, path);
  const outside = join(home, "outside.md");
  await writeFile(outside, "# Private\n");
  await startLiveEdit(outside, "Elsewhere");
  const first = await startLiveEdit(file, "Alpha", 2);
  const alpha = { path, agent: "Alpha", line: 2, expiresAt: first.expiresAt };
  const next = await listen();
  expect(await next()).toEqual(snapshot(alpha));
  const again = await listen();
  expect(await again()).toEqual(snapshot(alpha));

  const second = await startLiveEdit(file, "Beta");
  const beta = { path, agent: "Beta", line: null, expiresAt: second.expiresAt };
  for (const read of [next, again]) expect(await read()).toEqual(snapshot(alpha, beta));
  await finishLiveEdit(first.id);
  expect(await next()).toEqual(snapshot(beta));
  const updated = await updateLiveEdit(second.id, 12);
  expect(await next()).toEqual(snapshot({ ...beta, line: 12, expiresAt: updated.expiresAt }));
  await finishLiveEdit(second.id);
  expect(await next()).toEqual(snapshot());
});

it("reads the current line after all tabs disconnect and keeps concurrent subscribers up to date through rapid writes", async () => {
  const report = await startLiveEdit(join(root, path), "Alpha", 1);
  const next = await listen();
  expect((await next()).activity?.[0]?.line).toBe(1);
  await closeStreams();
  const latest = await updateLiveEdit(report.id, 2);
  const tabs = await Promise.all([listen(), listen()]);
  for (const read of tabs) {
    expect(await read()).toEqual(snapshot({ path, agent: "Alpha", line: 2, expiresAt: latest.expiresAt }));
  }

  for (const line of [3, 4, 5]) await updateLiveEdit(report.id, line);
  for (const read of tabs) {
    // A single file notification can cover several writes, but an old line must never reappear.
    let previous = 2;
    while (previous < 5) {
      const line = (await read()).activity?.[0]?.line;
      expect(line).toBeGreaterThan(previous);
      previous = line!;
    }
    expect(previous).toBe(5);
  }
});

it("keeps an empty stream quiet, watches the first registry write and stops reporting a removed file", async () => {
  const next = await listen();
  await writeFile(join(root, "Plans/new.md"), "# New\n");
  expect(await next()).toEqual({ type: "added", path: "Plans/new.md" });
  const report = await startLiveEdit(join(root, path), "Alpha");
  expect(await next()).toEqual(snapshot({ path, agent: "Alpha", line: null, expiresAt: report.expiresAt }));
  await rm(join(root, path));
  expect(await next()).toEqual({ type: "removed", path });
  expect(await next()).toEqual(snapshot());
});

it("clears the last report without a file change when its agent stops renewing", async () => {
  const report = await startLiveEdit(join(root, path), "Alpha");
  const clock = vi.spyOn(Date, "now").mockReturnValue(report.expiresAt - 250);
  const next = await listen();
  expect(await next()).toEqual(snapshot({ path, agent: "Alpha", line: null, expiresAt: report.expiresAt }));
  clock.mockReturnValue(report.expiresAt);
  expect(await next()).toEqual(snapshot());
});

it("requires the key and matching workspace for activity while keeping ordinary file events on older streams", async () => {
  await startLiveEdit(join(root, path), "Alpha");
  expect((await fetch(`${server.url}/api/events?workspace=${workspaceId(root)}`)).status).toBe(401);
  expect((await fetch(`${address}&workspace=${workspaceId(home)}`)).status).toBe(409);
  expect((await fetch(`${address}&workspace=${workspaceId(root)}`, { method: "POST" })).status).toBe(404);
  const legacy = await listen(address);
  const ambiguous = await listen(`${address}&workspace=${workspaceId(root)}&workspace=${workspaceId(home)}`);
  const next = await listen();
  expect((await next()).type).toBe("activity");
  await writeFile(join(root, "Plans/new.md"), "# New\n");
  for (const read of [legacy, ambiguous]) expect(await read()).toEqual({ type: "added", path: "Plans/new.md" });
});
