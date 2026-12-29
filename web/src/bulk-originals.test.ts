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
