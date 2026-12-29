// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { afterEach, expect, vi } from "vitest";
import { api } from "./api";
import { confluence } from "./confluence";
import { scene } from "./mock";
import { button, Events, fill, test, transport, waitFor } from "./testDesk";

const text = (selector: string) => document.querySelector(selector)?.textContent ?? "";
const check = () => button("Check for changes");
const search = () => document.querySelector<HTMLInputElement>('dialog [role="combobox"]')!;
const options = () => [...document.querySelectorAll<HTMLButtonElement>('dialog [role="option"]')];
const selected = () => text('dialog [role="option"][aria-selected="true"]');
const enter = () => search().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
async function folders() {
  (await waitFor(() => button("One folder"))).click();
  await waitFor(() => expect(search()).toBeTruthy());
}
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
  await folders();
  const folder = "confluence/Overview/Weekly notes";
  expect(check().disabled).toBe(true);
  expect(options().map((row) => row.textContent)).toEqual(["OverviewTop of space", "Old plansOverview", "Projects 2026Overview", "Weekly notesOverview"]);
  fill(search(), "overview / weekly");
  await waitFor(() => expect(options()).toHaveLength(1));
  enter();
  await waitFor(() => expect(selected()).toContain("Weekly notes"));
  expect(calls).toHaveLength(0);
  (await waitFor(() => button("Check for changes"))).click();
  const approve = await waitFor(() => button("Make 1 change"));
  expect(search()).toBeNull();
  expect(text("dialog")).toContain("Weekly notes");
  expect(document.activeElement?.textContent).toContain("Weekly notes");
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
  await waitFor(() => expect(selected()).toContain("Projects 2026"));
  button("Check for changes").click();
  await waitFor(() => button("Make 1 change"));
  expect(text("dialog")).toContain("Refunds");
  expect(text("dialog")).not.toContain("Reading list");
  button("Make 1 change").click();
  await waitFor(() => expect(text("dialog")).toContain("1 change made"));
  button("Done").click();
  await waitFor(() => expect(document.querySelector("dialog")).toBeNull());
  button("Bulk sync").click();
  await waitFor(() => expect(button("Entire space").getAttribute("aria-pressed")).toBe("true"));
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
  await waitFor(() => expect(button("Entire space").getAttribute("aria-pressed")).toBe("true"));
});

test("clearing a folder search never switches to the entire personal space", async () => {
  await showSpace();
  button("Bulk sync").click();
  await folders();
  expect(document.activeElement).toBe(search());
  options()[2]!.click();
  await waitFor(() => expect(check().disabled).toBe(false));
  fill(search(), "nothing matches this name");
  await waitFor(() => expect(options()).toHaveLength(0));
  expect(search().getAttribute("aria-expanded")).toBe("false");
  expect(text("dialog")).toContain("No matches");
  expect(check().disabled).toBe(true);
  button("Clear search").click();
  await waitFor(() => expect(options().length).toBeGreaterThan(1));
  expect(check().disabled).toBe(true);
  expect(button("One folder").getAttribute("aria-pressed")).toBe("true");
  button("Entire space").click();
  await waitFor(() => expect(check().disabled).toBe(false));
  expect(search()).toBeNull();
});

test("a removed empty folder must be chosen again before any sync can start", async () => {
  await showSpace();
  button("Bulk sync").click();
  await folders();
  options().find((item) => item.textContent?.includes("Old plans"))!.click();
  await waitFor(() => expect(check().disabled).toBe(false));
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const response = await transport(url, init);
    if (url !== "/__mock/mirror") return response;
    const data = await response.json();
    delete data.mirror.folders["confluence/Overview/Archive"];
    return Response.json(data);
  });
  emit({ type: "mirror" });
  await waitFor(() => expect(text('dialog [role="alert"]')).toContain("no longer here"));
  expect(check().disabled).toBe(true);
  expect(button("One folder").getAttribute("aria-pressed")).toBe("true");
});

test("a sync starting in another tab pauses a folder check without changing its scope", async () => {
  await showSpace();
  button("Bulk sync").click();
  await folders();
  options().find((item) => item.textContent?.includes("Weekly notes"))!.click();
  await waitFor(() => expect(check().disabled).toBe(false));
  progress(12);
  try {
    await waitFor(() => expect(check().disabled).toBe(true));
    expect(text('dialog [role="status"]')).toContain("Another sync is running");
  } finally {
    emit({ type: "progress", progress: null });
  }
  await waitFor(() => expect(check().disabled).toBe(false));
  expect(selected()).toContain("Weekly notes");
});

test("after reconnecting, the next check still uses the chosen folder", async () => {
  await confluence.disconnect();
  await showSpace();
  const calls: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (!url.endsWith("/mirror/bulk/plan")) return transport(url, init);
    calls.push(JSON.parse(String(init?.body)));
    return transport(url, init);
  });
  button("Bulk sync").click();
  await folders();
  options().find((item) => item.textContent?.includes("Weekly notes"))!.click();
  await waitFor(() => expect(check().disabled).toBe(false));
  check().click();
  (await waitFor(() => button("Connect"))).click();
  await waitFor(() => expect(document.querySelector("input[name=token]")).toBeTruthy());
  fill(document.querySelector<HTMLInputElement>("input[name=site]")!, "example.atlassian.net");
  fill(document.querySelector<HTMLInputElement>("input[name=email]")!, "reader@example.test");
  fill(document.querySelector<HTMLInputElement>("input[name=token]")!, "mock-only-value");
  button("Connect").click();
  await waitFor(() => expect(selected()).toContain("Weekly notes"));
  check().click();
  await waitFor(() => expect(text("dialog")).toContain("Up to date"));
  expect(calls).toEqual(Array(2).fill({ folder: "confluence/Overview/Weekly notes" }));
  button("Change").click();
  await waitFor(() => expect(selected()).toContain("Weekly notes"));
  expect(text("dialog")).not.toContain("Up to date");
});
