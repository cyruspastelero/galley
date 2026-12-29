// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { afterEach, expect } from "vitest";
import { edit, scene } from "./mock";
import { link } from "./model";
import { button, Events, path, test, waitFor } from "./testDesk";

const title = "Bulk update originals";
const emit = (event: object) => Events.stream.onmessage?.({ data: JSON.stringify({ path: "", ...event }) });
const destination = (path: string) => document.querySelector<HTMLAnchorElement>('.library nav a[href="' + link(path) + '"]');
const folderPath = () => document.querySelector(".folder-view small")?.textContent;
const action = (parent: string) => [...document.querySelectorAll<HTMLButtonElement>(parent + " button")].find((node) => node.textContent === title);

afterEach(async () => {
  document.querySelector<HTMLButtonElement>('dialog button[aria-label="Close"]')?.click();
  emit({ type: "progress", progress: null });
  location.hash = link(path);
  await waitFor(() => expect(document.querySelector("article h1")?.textContent).toBe("Webhook delivery"));
});

test("a My docs folder title opens its contents while the chevron only expands or collapses it", async () => {
  const before = location.hash;
  const disclosure = button("Collapse Plans");
  disclosure.focus();
  disclosure.click();
  await waitFor(() => expect(button("Expand Plans")).toBe(document.activeElement));
  expect(location.hash).toBe(before);
  expect(destination("Plans/search.md")).toBeNull();
  const folder = destination("Plans/");
  expect(folder?.textContent).toBe("Plans");
  folder!.click();
  await waitFor(() => expect(folderPath()).toBe("Plans/"));
  expect(folder?.getAttribute("aria-current")).toBe("page");
  expect(destination("Plans/search.md")).toBeTruthy();
  expect(action(".folder-view")?.disabled).toBe(false);
  expect(action(".library")).toBeUndefined();
});

test("a My docs parent keeps its page and has a separate folder link, including an index without children", async () => {
  edit("Plans/Release #2/index.md", "# Release checklist");
  emit({ type: "mirror" });
  await waitFor(() => expect(destination("Plans/Release #2/index.md")).toBeTruthy());
  for (const [doc, folder, name] of [["Engineering.md", "Engineering/", "Engineering"], ["Plans/Release #2/index.md", "Plans/Release #2/", "Release checklist"]] as const) {
    const page = destination(doc)!;
    const open = destination(folder);
    expect(page.textContent).toBe(name);
    expect(open?.getAttribute("aria-label")).toBe("Open folder " + name);
    expect(open?.closest(".tree-row")).toBe(page.closest(".tree-row"));
    page.click();
    await waitFor(() => expect(document.querySelector("article h1")?.textContent).toBe(name));
    open!.click();
    await waitFor(() => expect(folderPath()).toBe(folder));
    expect(action(".folder-view")).toBeTruthy();
    expect(document.querySelector(".folder-view a[href='" + link(doc) + "']")?.textContent).toContain("Open parent page");
  }
});

test("copy options offer bulk updates only for the My docs folder target", async () => {
  location.hash = link("Plans/");
  await waitFor(() => expect(folderPath()).toBe("Plans/"));
  button("Copy link or path for Engineering").click();
  await waitFor(() => button("Copy for agent"));
  expect(action("dialog.reference")).toBeTruthy();
  button("Document").click();
  await waitFor(() => expect(action("dialog.reference")).toBeUndefined());
  button("Folder").click();
  await waitFor(() => expect(action("dialog.reference")).toBeTruthy());
  emit({ type: "progress", progress: { phase: "saving", completed: 1, total: 2, path: "" } });
  await waitFor(() => expect(action("dialog.reference")?.disabled).toBe(true));
  emit({ type: "progress", progress: null });
  await waitFor(() => expect(action("dialog.reference")?.disabled).toBe(false));
  action("dialog.reference")!.click();
  await waitFor(() => expect(document.querySelector(".originals-summary [translate=no]")?.textContent).toBe("Engineering/"));
  expect(document.querySelector("dialog.reference")).toBeNull();
  expect(folderPath()).toBe("Plans/");
});

test("the personal space keeps its own sync actions even when the reader browses My docs", async () => {
  scene("synced");
  emit({ type: "mirror" });
  location.hash = link("confluence/Overview/Projects/");
  await waitFor(() => button("Bulk sync this folder"));
  expect(action(".folder-view")).toBeUndefined();
  expect(destination("confluence/Overview/Projects/")).toBeNull();
  button("Copy link or path for Projects 2026").click();
  await waitFor(() => button("Copy for agent"));
  expect(action("dialog.reference")).toBeUndefined();
  button("Close").click();
  button("My docs").click();
  await waitFor(() => expect(destination("Plans/")).toBeTruthy());
  expect(action(".folder-view")).toBeUndefined();
  location.hash = link("missing/");
  await waitFor(() => expect(folderPath()).toBe("missing/"));
  expect(action(".folder-view")).toBeUndefined();
});
