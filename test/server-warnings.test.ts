import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PageLinks } from "../src/confluence/links.js";
import { Mirror } from "../src/confluence/mirror.js";
import { buildDoc } from "../src/core/document.js";
import { ArrangedDocs } from "../src/server/arrange.js";
import { ConfluenceRoutes } from "../src/server/confluence-routes.js";
import { DocEvents } from "../src/server/events.js";
import { sendError } from "../src/server/http.js";
import { MirrorRoutes } from "../src/server/mirror-routes.js";
import { DocStore } from "../src/server/store.js";

const marker = "SENTINEL";
const failure = (code: string) => Object.assign(new Error("Unpublished text " + marker), {
  code, stack: "private stack " + marker, path: "/docs/" + marker + ".md",
});
let store: DocStore;
let output: string[];

beforeEach(async () => {
  store = await DocStore.open(await mkdtemp(join(tmpdir(), "galley-" + marker + "-")));
  output = [];
  vi.spyOn(process.stderr, "write").mockImplementation((value) => !!output.push(String(value)));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await store.settled();
  await rm(store.root, { recursive: true, force: true });
});

function checkWarning(operation: RegExp): string {
  expect(output).toHaveLength(1);
  const line = output[0]!;
  expect(line.includes(marker)).toBe(false);
  expect(line.trim().split("\n")).toHaveLength(1);
  expect(line).toMatch(operation);
  return line;
}

it("failed requests keep known system codes and drop private stacks", () => {
  const response = new ServerResponse(new IncomingMessage(new Socket()));
  sendError(response, failure("EACCES"));
  expect(response.statusCode).toBe(500);
  expect(checkWarning(/request/i)).toContain("EACCES");
});

it("a failed history still allows saving and reports the problem once without the folder path", async () => {
  await writeFile(join(store.root, ".galley"), "a file blocking history");
  await store.create("example.md", "First", "edited");
  await store.create("second.md", "Second", "edited");
  await store.settled();
  expect((await store.read("second.md")).markdown).toBe("Second");
  expect(checkWarning(/history/i)).toContain("Saving still works");
  expect(store.history.problem?.includes(marker)).toBe(false);
});

it("folder watcher warnings exclude paths but explain when files cannot be watched", async () => {
  const events = await DocEvents.start(store);
  try {
    events["watcher"].emit("error", failure("EMFILE"));
    expect(checkWarning(/watch/i)).toContain("EMFILE");
  } finally {
    await events.close();
  }
});

it("a background sync failure still reaches the connection handler without printing the page or custom error code", async () => {
  const mirror = new Mirror(store);
  const error = failure(marker);
  vi.spyOn(mirror, "record").mockRejectedValueOnce(error);
  const onError = vi.fn();
  const routes = new MirrorRoutes(mirror, () => Promise.reject(new Error("unexpected connection")), onError);
  routes.schedule(60_000);
  try {
    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(onError.mock.calls[0]?.[0] === error).toBe(true);
    checkWarning(/sync/i);
  } finally {
    await routes.close();
  }
});

it("draw.io fallback hides both the document name and the exception", async () => {
  const doc = buildDoc(marker + ".md", "# " + marker, new Date().toISOString());
  const routes = new ConfluenceRoutes(store, new Mirror(store), () => vi.fn(), new ArrangedDocs(store, "unused"));
  vi.spyOn(PageLinks.prototype, "all").mockRejectedValueOnce(failure("ENOENT"));
  expect(await routes.withDrawings(doc) === doc).toBe(true);
  expect(checkWarning(/draw\.io/)).toContain("ENOENT");
});

it("page link maintenance never prints arbitrary thrown values", async () => {
  const routes = new ConfluenceRoutes(store, new Mirror(store), () => vi.fn(), new ArrangedDocs(store, "unused"));
  await routes.updateLinks(() => Promise.reject(marker + "\nsecond line"));
  checkWarning(/page link/i);
});
