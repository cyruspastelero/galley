// @vitest-environment jsdom
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BulkOriginals } from "./BulkOriginals";

const site = "sample.atlassian.net";
const folder = "Release notes/";
const workspace = "/sample";
const copy = (id: number, name: string) => ({
  path: folder + name + ".md", title: "Plan " + id, hash: "saved-" + id,
  source: {
    site, spaceId: "5", pageId: String(id), url: "https://" + site + "/wiki/pages/" + id, title: "Original " + id,
    trail: ["Shared"], version: 2, isCurrent: false, key: "source-" + id, isReplacing: false,
  },
});
const first = copy(81, "Design");
const second = copy(82, "Guides/Delivery");
const third = copy(83, "Support");
let copies = [first, second];
let problems: { path: string; reason: string }[];
let requests: string[];
let updates: Record<string, unknown>[];
let stale: string;
let remoteEdit: string;
let failed: string;
let unchanged: number;
let hold: (() => Promise<void>) | undefined;
let reviewed: string[];
let root: Root;
let container: HTMLDivElement;
const open = vi.fn();
const close = vi.fn();
const connect = vi.fn();
const text = () => container.textContent ?? "";

async function transport(input: string, init?: RequestInit) {
  const { pathname, searchParams } = new URL(input, location.origin);
  const route = pathname.replace(/^\/api\//, "");
  requests.push(route);
  if (route === "confluence/originals" && searchParams.get("folder") === folder) {
    return Response.json({ copies, unchanged, problems });
  }
  if (route === "confluence" && searchParams.get("site") === site) {
    return Response.json({ site, connected: true, personName: "Reader", sites: [site] });
  }
  const body = init?.body && JSON.parse(String(init.body));
  const path = searchParams.get("path") ?? body?.path;
  const item = copies.find((entry) => entry.path === path);
  if (!item) throw new Error("Unexpected request");
  if (route === "confluence/compare" && searchParams.get("sourceKey") === item.source.key && searchParams.get("mode") === "update") {
    reviewed.push(item.path);
    return Response.json({
      before: "Old " + item.title, after: "New " + item.title, beforeTitle: item.source.title, afterTitle: item.title,
      version: remoteEdit === path ? 3 : 2, url: item.source.url, notes: [], approval: "review-" + item.hash,
    });
  }
  if (route === "doc") return Response.json({
    ...item, hash: stale === path ? "new" : item.hash, status: null, modifiedAt: "", assets: [], notes: [],
    markdown: "", words: 3, blocks: [], headings: [],
  });
  if (route === "confluence/original" && init?.method === "POST") {
    updates.push(body);
    await hold?.();
    if (failed === path) return Response.json({ error: "Review the latest version.", code: "would-lose-content", approval: "private" }, { status: 409 });
    return Response.json({ url: item.source.url, title: item.title, created: false, personName: "Reader", isAuthor: true, notes: [] });
  }
  throw new Error("Unexpected route " + route);
}

beforeEach(() => {
  copies = [first, second];
  problems = [];
  requests = [];
  updates = [];
  reviewed = [];
  unchanged = 3;
  stale = remoteEdit = failed = "";
  hold = undefined;
  vi.clearAllMocks();
  vi.stubGlobal("fetch", transport);
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  root.unmount();
  container.remove();
  vi.unstubAllGlobals();
});

function show() {
  root.render(createElement(BulkOriginals, { folder, root: workspace, open, close, connect }));
}
const waitFor = <T>(work: () => T) => vi.waitFor(work, { interval: 10, timeout: 2000 });
function button(text: string) {
  const target = [...container.querySelectorAll("button")].find((entry) => entry.textContent === text || entry.ariaLabel === text);
  if (!target) throw new Error("Missing button " + text);
  return target;
}
function check(path: string) {
  return [...container.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].find((entry) => entry.ariaLabel === "Include " + path)!;
}

function startScan() {
  let output!: ReadableStreamDefaultController<Uint8Array>;
  let request: RequestInit | undefined;
  const body = new ReadableStream<Uint8Array>({ start(controller) { output = controller; } });
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
    if (!input.includes("confluence/originals")) return transport(input, init);
    request = init;
    return new Response(body, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8" } });
  });
  const write = (line: string) => output.enqueue(new TextEncoder().encode(line));
  const send = (record: object) => write(JSON.stringify(record) + "\n");
  show();
  return { send, write, end: () => output.close(), request: () => request };
}

it("shows progress immediately, then counts checked copies and names the current file before any comparison", async () => {
  const scan = startScan();
  const bar = () => container.querySelector("progress");
  await waitFor(() => expect(bar()).toBeTruthy());
  expect(bar()!.hasAttribute("value")).toBe(false);
  expect(bar()!.getAttribute("aria-label")).toContain("Checking local copies");
  await waitFor(() => expect(new Headers(scan.request()?.headers).get("accept")).toBe("application/x-ndjson"));
  scan.send({ completed: 0, total: 5, path: first.path });
  await waitFor(() => expect(text()).toContain("Design.md"));
  expect(bar()!.max).toBe(5);
  expect(bar()!.value).toBe(0);
  scan.write('{"completed":3,"total":5,');
  scan.write('"path":"Release notes/Guides/Delivery.md"}\n');
  await waitFor(() => expect(text()).toContain("3 of 5"));
  expect(text()).toContain("Guides/Delivery.md");
  expect(bar()!.value).toBe(3);
  expect(reviewed).toEqual([]);
  expect(updates).toEqual([]);
  scan.send({ completed: 4, total: 5, path: folder + "Other.md" });
  scan.send({ copies, unchanged, problems });
  scan.end();
  await waitFor(() => button("Update 2 originals"));
  expect(bar()).toBeNull();
  expect(text()).toContain("3 unchanged");
  expect(reviewed).toEqual([first.path, second.path]);
  expect(updates).toEqual([]);
});

it("lets the reader retry an interrupted local scan without sending partial results", async () => {
  const scan = startScan();
  scan.send({ completed: 1, total: 5, path: first.path });
  scan.end();
  await waitFor(() => button("Check again"));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Check again");
  expect(reviewed).toEqual([]);
  expect(updates).toEqual([]);
  vi.stubGlobal("fetch", transport);
  button("Check again").click();
  await waitFor(() => button("Update 2 originals"));
  expect(container.querySelector("progress")).toBeNull();
});

it.each([
  { completed: 1, total: 5, path: "../sibling.md" },
  { completed: 5, total: 5, path: first.path },
  { completed: 1.5, total: 5, path: first.path },
  { completed: 1, total: 6, path: first.path },
  { completed: 0, total: 5, path: first.path },
])("rejects invalid scan progress ($completed of $total, $path) before contacting Confluence", async (frame) => {
  const scan = startScan();
  scan.send({ completed: 0, total: 5, path: second.path });
  scan.send(frame);
  scan.send({ copies, unchanged, problems });
  scan.end();
  await waitFor(() => button("Check again"));
  expect(text()).not.toContain("../sibling");
  expect(reviewed).toEqual([]);
});

it("stops before comparing when the final review omits a checked copy", async () => {
  const scan = startScan();
  scan.send({ completed: 0, total: 5, path: first.path });
  scan.send({ copies, unchanged: 2, problems });
  scan.end();
  await waitFor(() => button("Check again"));
  expect(reviewed).toEqual([]);
});

it("aborts local discovery when the dialog closes", async () => {
  const scan = startScan();
  scan.send({ completed: 1, total: 5, path: first.path });
  await waitFor(() => expect(text()).toContain("1 of 5"));
  root.render(null);
  await waitFor(() => expect(scan.request()?.signal?.aborted).toBe(true));
  scan.end();
  expect(reviewed).toEqual([]);
  expect(updates).toEqual([]);
});

it("counts only completed work and keeps an activity indicator during a single comparison and update", async () => {
  copies = [first];
  let compare!: () => void;
  let send!: () => void;
  const waiting = new Promise<void>((resolve) => { compare = resolve; });
  const writing = new Promise<void>((resolve) => { send = resolve; });
  hold = () => writing;
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    if (input.includes("confluence/compare")) await waiting;
    return transport(input, init);
  });
  show();
  const expectBusy = (label: string) => {
    const status = container.querySelector('[role="status"]')!;
    expect(status.textContent).toContain(label);
    expect(status.textContent).toContain("0 of 1");
    expect(status.textContent).toContain(first.title);
    expect(status.querySelector("progress")?.value).toBe(0);
    expect(status.querySelector("svg")).toBeTruthy();
  };
  try {
    await waitFor(() => expectBusy("Comparing with Confluence"));
    compare();
    (await waitFor(() => button("Update 1 original"))).click();
    await waitFor(() => expectBusy("Updating originals"));
  } finally {
    compare();
    send();
  }
  await waitFor(() => expect(text()).toContain("1 updated"));
});

it("shows the diff for each copy and sends only the selected original with its own approval", async () => {
  show();
  await waitFor(() => button("Update 2 originals"));
  expect(text()).toContain(folder);
  expect(text()).toContain("3 unchanged");
  expect(text()).toContain("Reader");
  expect(text()).toContain("Old Plan 81");
  expect(text()).toContain("New Plan 81");
  expect(reviewed).toEqual([first.path, second.path]);
  expect(updates).toEqual([]);
  button("Review " + second.path).click();
  await waitFor(() => expect(text()).toContain("New Plan 82"));
  check(first.path).click();
  (await waitFor(() => button("Update 1 original"))).click();
  await waitFor(() => expect(text()).toContain("1 updated"));
  expect(updates).toEqual([{ path: second.path, baseHash: second.hash, sourceKey: second.source.key, comparison: "review-saved-82", pictures: {} }]);
  expect(text()).not.toContain("source-82");
  expect(requests.some((route) => /replace|publish|mirror|push/.test(route))).toBe(false);
});

it("keeps changed originals out of bulk writes and fails closed if the local file changes after review", async () => {
  copies.push(third);
  remoteEdit = first.path;
  problems = [{ path: folder + "Another.md", reason: "Two copies point to this page." }];
  show();
  const update = await waitFor(() => button("Update 2 originals"));
  expect(check(first.path)?.checked).not.toBe(true);
  button("Review " + first.path).click();
  await waitFor(() => expect(text()).toContain("changed in Confluence"));
  stale = second.path;
  update.click();
  await waitFor(() => expect(text()).toContain("1 updated"));
  expect(updates.map((item) => item.path)).toEqual([third.path]);
  button("Review " + second.path).click();
  await waitFor(() => expect(text()).toContain("changed"));
  button("Open document").click();
  expect(open).toHaveBeenCalledWith(second.path);
});

it("never resends an approval to overwrite blocked content and keeps successful results", async () => {
  failed = first.path;
  show();
  (await waitFor(() => button("Update 2 originals"))).click();
  await waitFor(() => expect(text()).toContain("1 updated"));
  expect(updates).toHaveLength(2);
  expect(updates.every((request) => !("overwrite" in request))).toBe(true);
  expect(text()).toContain("Review the latest version.");
  expect(text()).not.toContain("private");
});

it("stops a running batch after the in-flight page without submitting the remaining pages", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  hold = () => pending;
  show();
  const send = await waitFor(() => button("Update 2 originals"));
  send.click();
  send.click();
  await waitFor(() => expect(updates).toHaveLength(1));
  button("Stop after this page").click();
  release();
  await waitFor(() => expect(text()).toContain("1 updated"));
  expect(updates).toHaveLength(1);
  expect(text()).toContain("Not sent");
});

it("keeps an empty or unchanged folder entirely local", async () => {
  copies = [];
  show();
  await waitFor(() => expect(text()).toContain("No changes to send"));
  expect(requests).toEqual(["confluence/originals"]);
  expect(container.querySelector("button.primary:not([disabled])")?.textContent).toBe("Done");
});

it("refuses to compare a response containing a sibling path or wrong source", async () => {
  copies = [{ ...first, path: "Release notes archive/Design.md" }];
  show();
  await waitFor(() => expect(container.querySelector('[role="alert"]')).toBeTruthy());
  expect(requests).toEqual(["confluence/originals"]);
});

it("requires a deliberate selection across Confluence spaces and identifies each destination", async () => {
  copies = [first, { ...second, source: { ...second.source, spaceId: "7", trail: ["Engineering"] } }];
  show();
  await waitFor(() => expect(text()).toContain("multiple spaces"));
  expect(check(first.path).checked).toBe(false);
  expect(check(second.path).checked).toBe(false);
  expect(text()).toContain("Engineering");
  check(second.path).click();
  (await waitFor(() => button("Update 1 original"))).click();
  await waitFor(() => expect(text()).toContain("1 updated"));
  expect(updates.map((request) => request.path)).toEqual([second.path]);
});

it("isolates a disconnected site and offers a way to reconnect the same site", async () => {
  const other = "second.atlassian.net";
  copies = [first, { ...second, source: { ...second.source, site: other, url: second.source.url.replace(site, other) } }];
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) =>
    input.includes("site=" + other) ? Response.json({ connected: false, wanted: other, sites: [site] }) : transport(input, init));
  show();
  await waitFor(() => button("Update 1 original"));
  expect(reviewed).toEqual([first.path]);
  button("Review " + second.path).click();
  (await waitFor(() => button("Connect"))).click();
  expect(connect).toHaveBeenCalledWith(other);
  expect(updates).toEqual([]);
});

it("never contacts Confluence for a page URL that does not match the recorded ID", async () => {
  copies = [{ ...first, source: { ...first.source, url: second.source.url } }];
  show();
  await waitFor(() => expect(container.querySelector('[role="alert"]')).toBeTruthy());
  expect(requests).toEqual(["confluence/originals"]);
});
