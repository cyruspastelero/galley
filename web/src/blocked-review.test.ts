// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { afterEach, beforeEach, expect, vi } from "vitest";
import { confluence, type PushStep } from "./confluence";
import { scene } from "./mock";
import { link } from "./model";
import { button, Events, test, transport, waitFor } from "./testDesk";

const path = "confluence/Overview/Weekly notes/Week 52.md";
const site = "example.atlassian.net";
const url = "https://" + site + "/wiki/pages/502";
const step = { action: "blocked", title: "Week 52", path, url, detail: "Edited on both sides.", notes: [], reviewPageId: "502" } as const;
const dialog = () => document.querySelector("dialog");
const text = () => dialog()?.textContent ?? "";
const requests: string[] = [];
const writes: string[] = [];
let steps: Partial<PushStep>[];
let pageUrl: string;
let comparisonUrl: string;

beforeEach(async () => {
  await confluence.connect(site, "reader@example.test", "mock-only-value");
  scene("conflict");
  Events.stream.onmessage?.({ data: JSON.stringify({ type: "mirror", path: "" }) });
  location.hash = link("confluence/Overview.md");
  await waitFor(() => expect(document.querySelector("article h1")?.textContent).toBe("Overview"));
  await waitFor(() => button("Review"));
  steps = [{ ...step, notes: [] }];
  pageUrl = comparisonUrl = url;
  requests.length = writes.length = 0;
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(address, location.href);
    if ((pathname.endsWith("/confluence/push") && !init?.method) || pathname.endsWith("/mirror/bulk/plan")) {
      return Response.json({ site, approval: "plan", steps, leftOut: [] });
    }
    if (pathname.endsWith("/confluence/page") && searchParams.get("path") === path) {
      return Response.json({ page: { url: pageUrl, isCurrent: false }, suggestedParent: null });
    }
    if (pathname.endsWith("/confluence/compare")) {
      requests.push(searchParams.get("path")!);
      const comparison = await (await transport(address, init)).json();
      return Response.json({ ...comparison, url: comparisonUrl });
    }
    if (init?.method === "POST") writes.push(pathname);
    return transport(address, init);
  });
});
afterEach(async () => {
  dialog()?.querySelector<HTMLButtonElement>('[aria-label="Close"]')?.click();
  document.querySelector<HTMLButtonElement>('[aria-label="Close publish panel"]')?.click();
  await waitFor(() => expect(document.querySelector("dialog,.kit.publish")).toBeNull());
  vi.stubGlobal("fetch", transport);
});

async function blocked() {
  button("Review").click();
  await waitFor(() => expect(text()).toContain("Edited on both sides."));
}

test("a blocked change opens the right document and its comparison without sending anything", async () => {
  await blocked();
  expect(text()).not.toMatch(/Make \d/);
  button("Check again");
  button("Done");
  expect(text()).not.toContain("Cancel");
  button("Review changes for Week 52").click();
  await waitFor(() => expect(document.querySelector(".page-comparison")).toBeTruthy());
  expect(location.hash).toBe(link(path));
  expect(text()).toContain("Update page");
  expect(requests).toEqual([path]);
  expect(writes).toEqual([]);
});

test("a page already on screen still gets a fresh identity check before opening a comparison", async () => {
  location.hash = link(path);
  await waitFor(() => expect(document.querySelector("article h1")?.textContent).toBe("Week 52"));
  await waitFor(() => button("Update page"));
  await blocked();
  pageUrl = "https://" + site + "/wiki/pages/997";
  button("Review changes for Week 52").click();
  await waitFor(() => expect(document.querySelector(".toast")?.textContent).toContain("changed"));
  expect(document.querySelector("dialog,.kit.publish")).toBeNull();
  expect(requests).toEqual([]);
  expect(writes).toEqual([]);
});

test("a comparison for another page cannot be approved if the link changed after the lookup", async () => {
  await blocked();
  comparisonUrl = "https://other.atlassian.net/wiki/pages/502";
  button("Review changes for Week 52").click();
  await waitFor(() => expect(requests).toEqual([path]));
  await waitFor(() => expect(dialog()?.querySelector('[role="alert"], .page-comparison')).toBeTruthy());
  expect(text()).not.toContain("Update page");
  expect(text()).toContain("changed");
  expect(writes).toEqual([]);
});

test("taking the remote version still asks before discarding local edits", async () => {
  await blocked();
  const accept = dialog()?.querySelector<HTMLButtonElement>('[aria-label="Use Confluence’s version of Week 52"]');
  expect(accept).toBeTruthy();
  accept!.click();
  await waitFor(() => expect(text()).toContain("Use Confluence’s version?"));
  expect(text()).toContain(".galley/trash");
  expect(writes).toEqual([]);
});

test("a matching title alone only offers navigation and recheck, never an update", async () => {
  steps = [{ ...step, path: "confluence/Overview/Projects/Refunds.md", title: "Refunds", notes: [], reviewPageId: undefined }];
  await blocked();
  expect(text()).not.toContain("Review changes");
  button("Open document Refunds");
  steps = [];
  button("Check again").click();
  await waitFor(() => expect(text()).toContain("already matches"));
  expect(requests).toEqual([]);
  expect(writes).toEqual([]);
});

test("a deleted document stays out of local navigation", async () => {
  steps = [{ ...step, path: "confluence/gone.md", notes: [], reviewPageId: undefined }];
  await blocked();
  expect(text()).not.toContain("Open document");
  expect(dialog()?.querySelector<HTMLAnchorElement>("a")?.href).toBe(url);
  button("Check again");
  expect(writes).toEqual([]);
});

test("bulk sync can review one blocked page without applying the other ready changes", async () => {
  steps.push({ ...step, action: "move", notes: [], reviewPageId: undefined });
  button("Bulk sync").click();
  (await waitFor(() => button("Check for changes"))).click();
  await waitFor(() => button("Make 1 change"));
  button("Review changes for Week 52").click();
  await waitFor(() => expect(document.querySelector(".page-comparison")).toBeTruthy());
  expect(requests).toEqual([path]);
  expect(writes).toEqual([]);
});
