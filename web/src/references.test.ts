// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { act } from "react";
import { afterEach, expect, vi } from "vitest";
import { scene } from "./mock";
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
  expect(document.querySelector('dialog.reference [role="status"]')?.textContent).toBe("");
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
  expect(document.querySelector('dialog.reference [role="status"]')?.textContent).toContain("Clipboard access is blocked");
});

test("a late clipboard denial cannot replace the confirmation for a newer copy", async () => {
  button("Copy link or path for Engineering").click();
  await waitFor(() => button("Copy for agent"));
  const reference = delayCopy();
  await copied("Copy for agent");
  await copied("Copy folder path");
  const status = () => document.querySelector('dialog.reference [role="status"]')?.textContent;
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
