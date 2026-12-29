// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { afterEach, beforeAll, expect } from "vitest";
import { edit, elsewhere, scene } from "./mock";
import { link } from "./model";
import { button, Events, fill, key, path, test, waitFor } from "./testDesk";

const dialog = () => document.querySelector<HTMLDialogElement>("dialog[open]");
const input = () => dialog()!.querySelector<HTMLInputElement>('input[role="combobox"]')!;
const selected = () => document.getElementById(input().getAttribute("aria-activedescendant") ?? "");
const target = (path: string) => dialog()?.querySelector<HTMLAnchorElement>('a[href="' + link(path) + '"]');
const row = (path: string) => target(path)?.closest('[role="treeitem"]');
const press = (key: string, init?: KeyboardEventInit) =>
  input().dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true, bubbles: true, ...init }));
const refresh = () => Events.stream.onmessage?.({ data: JSON.stringify({ type: "mirror", path: "" }) });
const overview = "confluence/Overview/";
const projects = overview + "Projects/";
const weekly = overview + "Weekly notes/";
const special = "Plans/Release #2/client.md";

beforeAll(async () => {
  scene("synced");
  edit(special, "# Review checklist");
  edit("Plans/beta.md", "# Launch plan");
  edit("Plans/alpha.md", "# Launch plan");
  edit("mine/receipt.md", "# Receipts");
  refresh();
  await waitFor(() => expect(document.querySelector('.library [title="' + special + '"]')).toBeTruthy());
});

async function browse() {
  key("k", true);
  await waitFor(() => expect(dialog()).toBeTruthy());
  expect(dialog()!.getAttribute("aria-label")).toBe("Go to");
  expect(input()).toBe(document.activeElement);
  expect(input().getAttribute("aria-controls")).toBe(dialog()!.querySelector('[role="tree"]')?.id);
}

afterEach(async () => {
  dialog()?.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.click();
  location.hash = link(path);
  await waitFor(() => {
    expect(dialog()).toBeNull();
    expect(document.querySelector("article h1")?.textContent).toBe("Webhook delivery");
  });
});

test("Go to starts at the open document, shows both libraries and keeps actions out of the tree", async () => {
  await browse();
  expect(dialog()?.textContent).toContain("Confluence");
  expect(dialog()?.textContent).toContain("My docs");
  expect(dialog()?.textContent).not.toContain("Move to trash");
  expect(row("Engineering.md")?.getAttribute("aria-expanded")).toBe("true");
  expect(target("Engineering/")).toBeTruthy();
  expect(row(path)?.getAttribute("aria-level")).toBe("3");
  expect(selected()).toBe(row(path));
  expect(target(path)?.getAttribute("aria-current")).toBe("page");
  button("Actions").click();
  await waitFor(() => expect(dialog()?.textContent).toContain("Move to trash"));
  expect(dialog()?.textContent).toContain("Webhook delivery");
  expect(dialog()?.querySelector('[role="tree"]')).toBeNull();
  button("Files & folders").click();
  await waitFor(() => expect(selected()).toBe(row(path)));
});

test("left goes up or collapses, right expands or enters, and Enter alone opens the selected doc", async () => {
  await browse();
  const start = location.hash;
  expect(press("ArrowLeft")).toBe(false);
  await waitFor(() => expect(selected()).toBe(row("Engineering.md")));
  press("ArrowLeft");
  await waitFor(() => expect(target(path)).toBeNull());
  expect(row("Engineering.md")?.getAttribute("aria-expanded")).toBe("false");
  press("ArrowRight");
  await waitFor(() => expect(target(path)).toBeTruthy());
  press("ArrowRight");
  await waitFor(() => expect(selected()).toBe(row(path)));
  press("ArrowDown");
  await waitFor(() => expect(selected()).toBe(row("Engineering/api.md")));
  expect(location.hash).toBe(start);
  expect(press("Enter")).toBe(false);
  await waitFor(() => expect(document.querySelector("article h1")?.textContent).toBe("API conventions"));
  expect(dialog()).toBeNull();
});

test("opening a folder by its name is distinct from opening its index or its page", async () => {
  button("Go to").click();
  await waitFor(() => expect(input()).toBeTruthy());
  fill(input(), "Runbooks");
  await waitFor(() => expect(selected()).toBe(row("Runbooks/index.md")));
  expect(target("Runbooks/")?.getAttribute("aria-label")).toBe("Open folder Runbooks");
  expect(target("Runbooks/")?.tabIndex).toBe(0);
  target("Runbooks/")!.click();
  await waitFor(() => expect(document.querySelector(".folder-view h1")?.textContent).toBe("Runbooks"));
  expect(document.querySelector(".crumb")?.textContent).toContain("Runbooks");
  await browse();
  target("Runbooks/index.md")!.click();
  await waitFor(() => expect(document.querySelector("article h1")?.textContent).toBe("Runbooks"));
});

test("filtering keeps only the relevant branches, preserves Confluence names and highlights the matching title", async () => {
  await browse();
  const results = dialog()!.querySelector(".destinations")!;
  results.scrollTop = 120;
  results.scrollLeft = 64;
  fill(input(), "PAYMENT");
  await waitFor(() => expect(target(projects + "Payment retries.md")).toBeTruthy());
  expect([results.scrollTop, results.scrollLeft]).toEqual([0, 0]);
  expect(target(projects)?.textContent).toContain("Projects 2026");
  expect(target(overview)?.closest('[role="treeitem"]')?.getAttribute("aria-expanded")).toBe("true");
  expect(target("Engineering.md")).toBeNull();
  expect(target(projects + "Ledger export.md")).toBeNull();
  expect(selected()?.querySelector("mark")?.textContent).toBe("Payment");
  const trail = dialog()!.querySelector(".go-trail");
  expect(trail?.textContent).toContain("Confluence / Overview / Projects 2026");
  expect(trail?.getAttribute("href")).toBe(link(projects));
  target(projects)!.click();
  await waitFor(() => expect(document.querySelector(".folder-view h1")?.textContent).toBe("Projects 2026"));
  expect(document.querySelector("#view-confluence")?.getAttribute("aria-selected")).toBe("true");
});

test("plain, empty and page-backed folders open from the same tree without changing the route while browsing", async () => {
  await browse();
  const start = location.hash;
  const expand = dialog()!.querySelector<HTMLButtonElement>('[aria-label="Expand Weekly notes"]')!;
  expand.click();
  await waitFor(() => expect(target(weekly + "Week 52.md")).toBeTruthy());
  expect(location.hash).toBe(start);
  expect(document.activeElement).toBe(input());
  expect(target(weekly)).toBeTruthy();
  expect(target(overview + "Weekly notes.md")).toBeTruthy();
  expect(target("Plans/")).toBeTruthy();
  target(overview + "Archive/")!.click();
  await waitFor(() => expect(document.querySelector(".folder-view")?.textContent).toContain("This folder is empty."));
});

test("a filename or folder path can select a doc with a different title, even with spaces and #", async () => {
  await browse();
  fill(input(), "Launch plan");
  await waitFor(() => expect(dialog()?.textContent).toContain("alpha.md"));
  expect(dialog()?.textContent).toContain("beta.md");
  expect(row("Plans/alpha.md")?.getAttribute("aria-label")).toContain("alpha.md");
  fill(input(), "Release #2/client.md");
  await waitFor(() => expect(selected()).toBe(row(special)));
  expect(selected()?.textContent).toContain("Review checklist");
  expect(target(special)?.hash).toBe("#/Plans/Release%20%232/client.md");
  press("Enter");
  await waitFor(() => expect(document.querySelector("article h1")?.textContent).toBe("Review checklist"));
});

test("an empty match keeps the dialog open, Escape resets the search, and composing keys never activate a row", async () => {
  await browse();
  fill(input(), "not in my tree");
  await waitFor(() => expect(dialog()?.textContent).toContain("No files or folders found"));
  expect(selected()).toBeNull();
  press("Enter");
  expect(press("Escape")).toBe(false);
  await waitFor(() => expect(input().value).toBe(""));
  expect(press("ArrowDown", { altKey: true })).toBe(true);
  expect(press("Enter", { isComposing: true })).toBe(true);
  expect(press("Enter", { repeat: true })).toBe(false);
  expect(selected()).toBe(row(path));
});

test("Enter on plain and empty folders uses the same folder link as a click", async () => {
  for (const [name, folder] of [["Plans", "Plans/"], ["Old plans", overview + "Archive/"]] as const) {
    await browse();
    fill(input(), name);
    await waitFor(() => expect(selected()).toBe(row(folder)));
    press("Enter");
    await waitFor(() => expect(dialog()).toBeNull());
    expect(location.hash).toBe(link(folder));
    await waitFor(() => expect(document.querySelector(".folder-view h1")?.textContent).toBe(name));
  }
});

test("the folder path stays available for a selected child and opens that folder", async () => {
  await browse();
  const trail = dialog()!.querySelector<HTMLAnchorElement>(".go-trail")!;
  expect(trail?.textContent).toBe("My docs / Engineering");
  trail.click();
  await waitFor(() => expect(location.hash).toBe(link("Engineering/")));
  await waitFor(() => expect(document.querySelector(".folder-view h1")?.textContent).toBe("Engineering"));
});

test("Shift and Enter opens the folder beside a page, and a path ending in slash also goes there", async () => {
  await browse();
  fill(input(), "Engineering");
  await waitFor(() => expect(selected()).toBe(row("Engineering.md")));
  press("Enter", { shiftKey: true });
  await waitFor(() => expect(location.hash).toBe(link("Engineering/")));
  await waitFor(() => expect(document.querySelector(".folder-view h1")?.textContent).toBe("Engineering"));
  await browse();
  fill(input(), "Runbooks/");
  await waitFor(() => expect(selected()).toBe(row("Runbooks/index.md")));
  press("Enter");
  await waitFor(() => expect(location.hash).toBe(link("Runbooks/")));
});

test("a file path copied from disk still finds its title when the filename differs", async () => {
  await browse();
  fill(input(), "/workspace/handbook/Plans/Release #2/client.md");
  await waitFor(() => expect(dialog()?.textContent).toMatch(/Review checklist|No files or folders/));
  expect(selected()).toBe(row(special));
  expect(selected()).toBeTruthy();
});

test("a folder path copied without its last slash opens the folder, even beside a document", async () => {
  await browse();
  fill(input(), "/workspace/handbook/Engineering");
  await waitFor(() => expect(selected()).toBe(row("Engineering.md")));
  press("Enter");
  await waitFor(() => expect(location.hash).toBe(link("Engineering/")));
});

test("leaving a filter restores the branches that were open before typing", async () => {
  await browse();
  dialog()!.querySelector<HTMLButtonElement>('[aria-label="Expand Weekly notes"]')!.click();
  await waitFor(() => expect(target(weekly + "Week 52.md")).toBeTruthy());
  fill(input(), "Plans");
  await waitFor(() => expect(target(weekly + "Week 52.md")).toBeNull());
  press("Escape");
  await waitFor(() => expect(input().value).toBe(""));
  expect(target(weekly + "Week 52.md")).toBeTruthy();
});

test("a folder named mine is independent of the My docs heading", async () => {
  await browse();
  const ids = [...dialog()!.querySelectorAll('[role="treeitem"]')].map((element) => element.id);
  expect(new Set(ids).size).toBe(ids.length);
  fill(input(), "mine");
  await waitFor(() => expect(selected()).toBe(row("mine/")));
  press("Enter");
  await waitFor(() => expect(location.hash).toBe(link("mine/")));
});

test("opening the same document again reveals it in the tree even when its parent was closed", async () => {
  button("Collapse Engineering").click();
  await waitFor(() => expect(document.querySelector('.library a[aria-current]')).toBeNull());
  await browse();
  target(path)!.click();
  await waitFor(() => expect(dialog()).toBeNull());
  await waitFor(() => expect(document.querySelector('.library a[aria-current]')?.getAttribute("href")).toBe(link(path)));
});

test("Go to leaves a sidebar search untouched until a file or folder is opened", async () => {
  const sidebar = document.querySelector<HTMLInputElement>('.library input[type="search"]')!;
  fill(sidebar, "Launch plan");
  await waitFor(() => expect(document.querySelector(".library .result")).toBeTruthy());
  await browse();
  expect(sidebar.value).toBe("Launch plan");
  target("Plans/")!.click();
  await waitFor(() => expect(document.querySelector(".folder-view h1")?.textContent).toBe("Plans"));
  expect(document.querySelector<HTMLInputElement>('.library input[type="search"]')?.value).toBe("");
  expect(document.querySelector(".library .tree-row[data-selected]")?.textContent).toContain("Plans");
});

test("a refresh cannot redirect Enter to a different Confluence page taking over the same path", async () => {
  const old = projects + "Payment retries.md";
  const moved = projects + "Payments.md";
  await browse();
  fill(input(), "Payment retries");
  await waitFor(() => expect(selected()).toBe(row(old)));
  elsewhere(old, moved);
  elsewhere(projects + "Ledger export.md", old);
  refresh();
  await waitFor(() => expect(target(moved)).toBeTruthy());
  expect(target(old)?.textContent).toContain("Ledger export");
  expect(selected()).not.toBe(row(old));
});

test("a refresh cannot redirect Enter to the next match after a page disappears", async () => {
  await browse();
  fill(input(), "Week 5");
  const removed = weekly + "Week 51.md";
  await waitFor(() => expect(selected()).toBe(row(weekly + "Week 52.md")));
  press("ArrowDown");
  await waitFor(() => expect(selected()).toBe(row(removed)));
  elsewhere(removed, null);
  refresh();
  await waitFor(() => expect(target(removed)).toBeNull());
  expect(selected()).toBeNull();
  const start = location.hash;
  press("Enter");
  press("ArrowDown");
  await waitFor(() => expect(selected()).toBeTruthy());
  expect(location.hash).toBe(start);
});

test("a missing Confluence copy leaves the local library available without stale destinations", async () => {
  scene("missing");
  edit("new-notes.md", "# Notes");
  refresh();
  await waitFor(() => expect(document.querySelector('.library [title="new-notes.md"]')).toBeTruthy());
  await browse();
  expect(target(path)).toBeTruthy();
  expect(target(overview)).toBeNull();
});
