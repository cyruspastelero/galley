// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { afterEach, expect, vi } from "vitest";
import { api } from "./api";
import { confluence } from "./confluence";
import { scene } from "./mock";
import { button, Events, test, transport, waitFor } from "./testDesk";

const text = (selector: string) => document.querySelector(selector)?.textContent ?? "";
const emit = (event: object) => Events.stream.onmessage?.({ data: JSON.stringify({ path: "", ...event }) });
const progress = (completed: number) => emit({ type: "progress", progress: { phase: "saving", path: "plans/a.md", total: 100, completed } });

async function showSpace() {
  scene("synced");
  emit({ type: "mirror" });
  document.getElementById("view-confluence")!.click();
  await waitFor(() => button("Sync now"));
}

afterEach(async () => {
  vi.stubGlobal("fetch", transport);
  if (document.querySelector("dialog")) button("Close").click();
  await waitFor(() => expect(document.querySelector("dialog")).toBeNull());
});

test("a big sync shows the real page count without reloading the library on every step", async () => {
  await showSpace();
  const tree = vi.spyOn(api, "tree");
  try {
    emit({ type: "progress", progress: { phase: "listing", path: "", total: 0, completed: 500 } });
    await waitFor(() => expect(text(".space")).toContain("Finding pages… 500 found"));
    expect(document.querySelector("progress")?.hasAttribute("value")).toBe(false);
    emit({ type: "progress", progress: { phase: "checking", path: "", total: 0, completed: 250 } });
    await waitFor(() => expect(text(".space")).toContain("Checking folders… 250 items scanned"));
    for (let count = 0; count <= 60; count++) progress(count);
    await waitFor(() => expect(text(".space")).toContain("Saving pages 60 of 100"));
    const bar = document.querySelector("progress")!;
    expect([bar.value, bar.max]).toEqual([60, 100]);
    expect(tree).not.toHaveBeenCalled();
    progress(101);
    expect(bar.value).toBe(60);
    emit({ type: "progress", progress: null });
    await waitFor(() => expect(document.querySelector("progress")).toBeNull());
  } finally {
    tree.mockRestore();
  }
});

test("Bulk sync checks just a selected folder and needs approval before sending changes", async () => {
  await showSpace();
  const calls: { url: string; body: unknown }[] = [];
  const step = { action: "update", path: "confluence/Overview/Weekly notes/Week 52.md", title: "Week 52", url: "", detail: "", notes: [] };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (!url.startsWith("/__mock/mirror/bulk")) return transport(url, init);
    calls.push({ url, body: JSON.parse(String(init?.body)) });
    return Response.json(url.endsWith("/plan")
      ? { site: "example.atlassian.net", approval: "only-weeks", steps: [step, { ...step, action: "blocked", title: "Week 51", detail: "Edited on both sides." }], leftOut: [] }
      : { done: [step], failed: null });
  });
  button("Bulk sync").click();
  const select = await waitFor(() => {
    const element = document.querySelector<HTMLSelectElement>("dialog select");
    expect(element).toBeTruthy();
    return element!;
  });
  const folder = "confluence/Overview/Weekly notes";
  expect([...select.options].every(({ value }) => !value || value.startsWith("confluence/"))).toBe(true);
  expect([...select.options].find(({ value }) => value.endsWith("/Projects"))?.label).toBe("Overview / Projects 2026");
  select.value = folder;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  expect(calls).toHaveLength(0);
  (await waitFor(() => button("Check for changes"))).click();
  const approve = await waitFor(() => button("Make 1 change"));
  expect(calls).toEqual([{ url: "/__mock/mirror/bulk/plan", body: { folder } }]);
  expect(text("dialog")).toContain("Week 52");
  approve.click();
  await waitFor(() => expect(text("dialog")).toContain("1 change made"));
  expect(text("dialog")).toContain("Edited on both sides.");
  expect(calls[1]).toMatchObject({ url: "/__mock/mirror/bulk", body: { folder, approval: "only-weeks" } });
});

test("a copied folder link can start Bulk sync with just that folder selected", async () => {
  await confluence.connect("example.atlassian.net", "reader@example.test", "fixture-only");
  scene("changed");
  emit({ type: "mirror" });
  location.hash = "#/confluence/Overview/Projects/";
  await waitFor(() => expect(text(".folder-view")).toContain("Projects 2026"));
  button("Bulk sync this folder").click();
  await waitFor(() => expect(document.querySelector<HTMLSelectElement>("dialog select")?.value).toBe("confluence/Overview/Projects"));
  button("Check for changes").click();
  await waitFor(() => button("Make 1 change"));
  expect(text("dialog")).toContain("Refunds");
  expect(text("dialog")).not.toContain("Reading list");
  button("Make 1 change").click();
  await waitFor(() => expect(text("dialog")).toContain("1 change made"));
  button("Done").click();
  await waitFor(() => expect(document.querySelector("dialog")).toBeNull());
  button("Bulk sync").click();
  await waitFor(() => expect(document.querySelector<HTMLSelectElement>("dialog select")?.value).toBe(""));
  button("Check for changes").click();
  await waitFor(() => button("Make 1 change"));
  expect(text("dialog")).toContain("Reading list");
  expect(text("dialog")).not.toContain("Refunds");
});

test("the Confluence root folder opens a whole personal space review", async () => {
  await showSpace();
  location.hash = "#/confluence/";
  const action = await waitFor(() => button("Bulk sync personal space"));
  expect(text(".folder-view")).toContain("Overview");
  action.click();
  await waitFor(() => expect(document.querySelector<HTMLSelectElement>("dialog select")?.value).toBe(""));
});
