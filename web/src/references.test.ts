// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { act } from "react";
import { afterEach, expect, vi } from "vitest";
import { edit, scene } from "./mock";
import { link } from "./model";
import { button, Events, test, waitFor } from "./testDesk";

const copy = vi.fn(async (_text: string) => undefined);
const close = async () => {
  if (document.querySelector("dialog")) button("Close").click();
  await waitFor(() => expect(document.querySelector("dialog")).toBeNull());
};
async function copied(label: string) {
  copy.mockClear();
  Object.assign(navigator.clipboard, { writeText: copy });
  button(label).click();
  await waitFor(() => expect(copy).toHaveBeenCalledOnce());
  return copy.mock.calls[0]![0];
}
function delayCopy() {
  let succeed!: () => void;
  let deny!: () => void;
  copy.mockReturnValueOnce(new Promise<undefined>((resolve, reject) => {
    succeed = () => resolve(undefined);
    deny = () => reject(new Error("Clipboard access denied"));
  }));
  return { succeed, deny };
}
afterEach(close);

test("the open document menu copies a keyless local link", async () => {
  button("Document menu").click();
  await waitFor(() => button("Copy local link"));
  const url = new URL(await copied("Copy local link"));
  expect(url.hash).toBe("#/Engineering/webhooks.md");
  expect(url.searchParams.has("workspace")).toBe(true);
  expect(url.href).not.toContain("key=");
});

test("a folder and its parent document give an agent different paths", async () => {
  button("Copy link or path for Engineering").click();
  await waitFor(() => button("Copy for agent"));
  const folder = JSON.parse(await copied("Copy for agent"));
  expect(document.querySelector("dialog")?.textContent).not.toContain("Bulk sync");
  expect(folder).toMatchObject({ kind: "folder", path: "/workspace/handbook/Engineering" });
  expect(folder.localId).toBe("file:///workspace/handbook/Engineering/");
  expect(await copied("Copy local ID")).toBe(folder.localId);
  expect(new URL(folder.url).hash).toBe("#/Engineering/");
  expect(new URL(folder.url).searchParams.has("workspace")).toBe(true);
  expect(folder.url).not.toContain("key=");
  button("Document").click();
  await waitFor(() => button("Copy file path"));
  expect(await copied("Copy file path")).toBe("/workspace/handbook/Engineering.md");
  expect(await copied("Copy local ID")).toBe("file:///workspace/handbook/Engineering.md");
  expect(new URL(await copied("Copy local link")).hash).toBe("#/Engineering.md");
});

test("if clipboard access is denied, the exact agent reference is available to copy by hand", async () => {
  button("Copy link or path for Engineering").click();
  await waitFor(() => button("Copy for agent"));
  copy.mockRejectedValueOnce(new Error("Clipboard access denied"));
  const attempted = await copied("Copy for agent");
  const field = () => document.querySelector<HTMLTextAreaElement>("dialog.reference textarea");
  await waitFor(() => expect(field()?.value).toBe(attempted));
  expect(field()?.readOnly).toBe(true);
  button("Document").click();
  await waitFor(() => expect(field()).toBeNull());
});

test("a late clipboard denial for a folder cannot show its reference after switching to Document", async () => {
  button("Copy link or path for Engineering").click();
  await waitFor(() => button("Copy for agent"));
  const folder = delayCopy();
  await copied("Copy for agent");
  button("Document").click();
  await waitFor(() => button("Copy file path"));
  await act(async () => folder.deny());
  expect(document.querySelector("dialog.reference textarea")).toBeNull();
  expect(document.querySelector('dialog.reference .actions [role="status"]')?.textContent).toBe("");
});

test("a late clipboard success cannot hide the text for a newer denied copy", async () => {
  button("Copy link or path for Engineering").click();
  await waitFor(() => button("Copy for agent"));
  const path = delayCopy();
  await copied("Copy folder path");
  copy.mockRejectedValueOnce(new Error("Clipboard access denied"));
  const reference = await copied("Copy for agent");
  const field = () => document.querySelector<HTMLTextAreaElement>("dialog.reference textarea");
  await waitFor(() => expect(field()?.value).toBe(reference));
  await act(async () => path.succeed());
  expect(field()?.value).toBe(reference);
  expect(document.querySelector('dialog.reference .actions [role="status"]')?.textContent).toContain("Clipboard access is blocked");
});

test("a late clipboard denial cannot replace the confirmation for a newer copy", async () => {
  button("Copy link or path for Engineering").click();
  await waitFor(() => button("Copy for agent"));
  const reference = delayCopy();
  await copied("Copy for agent");
  await copied("Copy folder path");
  const status = () => document.querySelector('dialog.reference .actions [role="status"]')?.textContent;
  await waitFor(() => expect(status()).toBe("Path copied"));
  await act(async () => reference.deny());
  expect(status()).toBe("Path copied");
  expect(document.querySelector("dialog.reference textarea")).toBeNull();
});

test("a folder link opens just that branch and never tries to load a folder as Markdown", async () => {
  scene("synced");
  Events.stream.onmessage?.({ data: JSON.stringify({ type: "mirror", path: "" }) });
  location.hash = "#/confluence/Overview/Weekly%20notes/";
  const folder = () => document.querySelector(".folder-view");
  await waitFor(() => expect(folder()?.textContent).toContain("Week 52"));
  expect(folder()?.textContent).not.toContain("Reading list");
  expect(document.querySelector("main [role=alert]")).toBeNull();
  expect(document.querySelector("#view-confluence")?.getAttribute("aria-selected")).toBe("true");
  button("Copy link or path for Weekly notes").click();
  await waitFor(() => button("Copy for agent"));
  const reference = JSON.parse(await copied("Copy for agent"));
  expect(reference).toMatchObject({ kind: "folder", path: "/workspace/handbook/confluence/Overview/Weekly notes", pageId: "501", site: "example.atlassian.net" });
  expect(reference.url).toContain("#/confluence/Overview/Weekly%20notes/");
  await close();
  button("Copy link or path for Week 52").click();
  await waitFor(() => button("Copy for agent"));
  expect(JSON.parse(await copied("Copy for agent"))).toMatchObject({ kind: "document", pageId: "502" });
});

test("a Confluence folder without a parent page has its own folder ID", async () => {
  scene("synced");
  Events.stream.onmessage?.({ data: JSON.stringify({ type: "mirror", path: "" }) });
  document.getElementById("view-confluence")!.click();
  (await waitFor(() => button("Copy link or path for Projects 2026"))).click();
  await waitFor(() => button("Copy for agent"));
  const reference = JSON.parse(await copied("Copy for agent"));
  expect(reference).toMatchObject({ kind: "folder", folderId: "600", path: "/workspace/handbook/confluence/Overview/Projects" });
  expect(reference.pageId).toBeUndefined();
  expect(await copied("Copy folder path")).toBe(reference.path);
  const action = [...document.querySelectorAll("dialog.reference button")].find((item) => item.textContent === "Bulk sync this folder");
  expect(action).toBeTruthy();
  (action as HTMLButtonElement).click();
  await waitFor(() => expect(document.querySelector('dialog [role="option"][aria-selected="true"]')?.textContent).toContain("Projects 2026"));
});

const inFolder = (selector: string) => document.querySelector(".folder-view " + selector);
const folderLinks = (path: string) => [...document.querySelectorAll<HTMLAnchorElement>(".folder-view a")].filter((item) => item.hash === link(path));
async function openFolder(path: string) {
  location.hash = link(path);
  await waitFor(() => expect(inFolder('small[translate="no"]')?.textContent).toBe(path));
}

test("folder view uses an index as its parent page exactly once and links up by the parent folder title", async () => {
  scene("none");
  edit("Team #1/index.md", "# Release engineering");
  edit("Team #1/on-call/index.md", "# On-call handbook");
  Events.stream.onmessage?.({ data: JSON.stringify({ type: "mirror", path: "" }) });
  await openFolder("Team #1/on-call/");
  await waitFor(() => expect(inFolder("h1")?.textContent).toBe("On-call handbook"));
  expect(folderLinks("Team #1/on-call/index.md")).toHaveLength(1);
  expect(folderLinks("Team #1/on-call/index.md")[0]?.textContent).toContain("Open parent page");
  expect(inFolder("p")?.textContent).toContain("This folder is empty");
  const up = folderLinks("Team #1/")[0]!;
  expect(up.textContent).toContain("Release engineering");
  up.click();
  await waitFor(() => expect(inFolder("h1")?.textContent).toBe("Release engineering"));
  expect(folderLinks("")).toHaveLength(0);
  expect(folderLinks("Team #1/on-call/")).toHaveLength(1);
});

test("folder view prefers a sibling page and keeps a distinct index reachable", async () => {
  edit("playbooks.md", "# Working agreements");
  edit("playbooks/index.md", "# Other notes");
  edit("playbooks/ops/guide.md", "# Guide");
  Events.stream.onmessage?.({ data: JSON.stringify({ type: "mirror", path: "" }) });
  await openFolder("playbooks/ops/");
  await waitFor(() => expect(folderLinks("playbooks/")[0]?.textContent).toContain("Working agreements"));
  await openFolder("playbooks/");
  expect(inFolder("h1")?.textContent).toBe("Working agreements");
  expect(folderLinks("playbooks.md")[0]?.textContent).toContain("Open parent page");
  expect(folderLinks("playbooks/index.md")[0]?.textContent).toContain("Other notes");
});

test("folder view links up through named Confluence folders to the personal space", async () => {
  scene("synced");
  edit("confluence/Overview/Projects/design/spec.md", "# Design");
  edit("confluence.md", "# Local notes");
  Events.stream.onmessage?.({ data: JSON.stringify({ type: "mirror", path: "" }) });
  await openFolder("confluence/Overview/Projects/design/");
  await waitFor(() => expect(folderLinks("confluence/Overview/Projects/")[0]?.textContent).toContain("Projects 2026"));
  await openFolder("confluence/Overview/");
  expect(folderLinks("confluence/")[0]?.textContent).toContain("Confluence");
  await openFolder("confluence/");
  expect(folderLinks("")).toHaveLength(0);
  expect(folderLinks("confluence.md")).toHaveLength(0);
  expect(inFolder("button")?.textContent).toBe("Bulk sync personal space");
});

test("folder view distinguishes empty Confluence folders from missing ones before offering sync", async () => {
  scene("synced");
  Events.stream.onmessage?.({ data: JSON.stringify({ type: "mirror", path: "" }) });
  await openFolder("confluence/Overview/Archive/");
  await waitFor(() => expect(inFolder("h1")?.textContent).toBe("Old plans"));
  expect(inFolder("p")?.textContent).toContain("This folder is empty");
  expect(inFolder("button")?.textContent).toBe("Bulk sync this folder");
  await openFolder("confluence/Overview/missing/");
  expect(inFolder("p")?.textContent).toContain("This folder is no longer here");
  expect(inFolder("button")).toBeNull();
  expect(folderLinks("confluence/Overview/")[0]?.textContent).toContain("Overview");
});

test("folder view offers no cached files or bulk sync when the personal copy is missing", async () => {
  scene("missing");
  Events.stream.onmessage?.({ data: JSON.stringify({ type: "mirror", path: "" }) });
  await openFolder("confluence/");
  await waitFor(() => button("Copy it again"));
  expect(inFolder("p")?.textContent).toContain("This folder is no longer here");
  expect(inFolder("button")).toBeNull();
  expect(inFolder("a")).toBeNull();
});
