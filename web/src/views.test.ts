// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { expect, vi } from "vitest";
import { confluence } from "./confluence";
import { scene } from "./mock";
import type { Scene } from "./mockMirror";
import { button, Events, fill, key, openActions, path, test, transport, waitFor } from "./testDesk";

const text = (selector: string) => document.querySelector(selector)?.textContent ?? "";
const dialog = () => text("dialog");
const heading = () => text("article h1");
const tab = (name: string) => {
  const found = [...document.querySelectorAll<HTMLElement>("[role=tab]")].find((item) => item.textContent === name);
  if (!found) throw new Error("Missing tab " + name);
  return found;
};
const selected = () => text('[role=tab][aria-selected="true"]');
const library = () => [...document.querySelectorAll(".library nav a span")].map((item) => item.textContent);
const connect = () => confluence.connect("example.atlassian.net", "reader@example.test", "mock-only-value");
const week = "confluence/Overview/Weekly notes/Week 52.md";
function progress(active: boolean) {
  const progress = active ? { phase: "saving", completed: 1, total: 4, path: week } : null;
  Events.stream.onmessage?.({ data: JSON.stringify({ type: "progress", path: "", progress }) });
}

async function arrive(name: Scene) {
  scene(name);
  Events.stream.onmessage?.({ data: JSON.stringify({ type: "mirror", path: "" }) });
}
async function open(target: string, title: string) {
  location.hash = "#/" + target.split("/").map(encodeURIComponent).join("/");
  await waitFor(() => expect(heading()).toBe(title));
}

test("before the space is copied, everything is in My docs and nothing asks Confluence", async () => {
  const asked = vi.fn();
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (/confluence$|mirror\/|spaces|pages/.test(url)) asked(url);
    return transport(url, init);
  });
  expect(selected()).toBe("My docs");
  button("Publish");
  tab("Confluence").click();
  await waitFor(() => button("Copy my personal space"));
  expect(heading()).toBe("Webhook delivery");
  expect(asked).not.toHaveBeenCalled();
  vi.stubGlobal("fetch", transport);
});

test("while the first copy is in progress, My docs cannot start a push", async () => {
  tab("Confluence").click();
  progress(true);
  try {
    await waitFor(() => expect(button("Copy my personal space").disabled).toBe(true));
    tab("My docs").click();
    const push = await waitFor(() => button("Push to Confluence"));
    expect(push.disabled).toBe(true);
    push.click();
    await new Promise<void>((done) => setImmediate(done));
    expect(dialog()).toBe("");
  } finally {
    document.querySelector<HTMLButtonElement>('dialog [aria-label="Close"]')?.click();
    progress(false);
    tab("Confluence").click();
    await waitFor(() => expect(button("Copy my personal space").disabled).toBe(false));
  }
});

test("copying the space asks to connect first, then shows the pages with their Confluence names in order", async () => {
  button("Copy my personal space").click();
  const token = await waitFor(() => {
    const input = document.querySelector<HTMLInputElement>('dialog input[name="token"]');
    if (!input) throw new Error("No connect form");
    return input;
  });
  fill(document.querySelector<HTMLInputElement>('dialog input[name="site"]')!, "example.atlassian.net");
  fill(document.querySelector<HTMLInputElement>('dialog input[name="email"]')!, "reader@example.test");
  fill(token, "mock-only-value");
  button("Connect").click();
  await waitFor(() => expect(text(".space")).toContain("Synced just now"));
  expect(document.querySelector("dialog")).toBeNull();
  expect(library()).toEqual([
    "Overview", "Weekly notes", "Week 52", "Week 51", "Payment retries", "Ledger export", "Reading list",
  ]);
  for (const name of ["Alex Morgan", "Projects 2026", "Old plans"]) expect(text(".library")).toContain(name);
});

test("a link selects the view its doc is in, and the arrow keys switch views", async () => {
  await open(week, "Week 52");
  expect(selected()).toBe("Confluence");
  await open(path, "Webhook delivery");
  expect(selected()).toBe("My docs");
  expect(library()).not.toContain("Week 52");
  tab("My docs").focus();
  tab("My docs").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  await waitFor(() => expect(selected()).toBe("Confluence"));
  expect(document.activeElement).toBe(tab("Confluence"));
  expect(heading()).toBe("Webhook delivery");
  expect(JSON.stringify(localStorage)).toContain('\\"view\\":\\"confluence\\"');
  key("v");
  await waitFor(() => expect(selected()).toBe("My docs"));
});

test("search covers both views and says which one a result is in", async () => {
  const search = document.querySelector<HTMLInputElement>(".library input")!;
  fill(search, "re");
  await waitFor(() => expect(text(".library nav")).toContain("Reading list"));
  const place = (title: string) =>
    [...document.querySelectorAll(".result")].find((item) => item.textContent?.startsWith(title));
  expect(place("Reading list")?.textContent).toContain("Confluence / Overview");
  expect(place("Search rollout")?.textContent).toContain("My docs / Plans");
  expect(place("Reading list")?.getAttribute("title")).toBe("confluence/Overview/Reading list.md");
  (place("Reading list") as HTMLElement).click();
  location.hash = (place("Reading list") as HTMLAnchorElement).hash;
  await waitFor(() => expect(heading()).toBe("Reading list"));
  fill(search, "");
  await waitFor(() => expect(selected()).toBe("Confluence"));
});

test("a doc in My docs offers no publishing, only adding it to Confluence", async () => {
  await open("Plans/search.md", "Search rollout");
  await waitFor(() => button("Add to Confluence"));
  for (const label of ["Publish", "Update page", "Push to Confluence"]) expect(() => button(label)).toThrow();
  await openActions();
  await waitFor(() => expect(dialog()).toContain("Add to Confluence"));
  expect(dialog()).not.toContain("Publish to Confluence");
  expect(dialog()).not.toContain("Review changes");
  button("Close").click();
});

test("adding a doc asks for the page above it, moves it and shows the plan before anything is sent", async () => {
  const sent = vi.fn();
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (init?.method === "POST") sent(url, JSON.parse(String(init.body)));
    return transport(url, init);
  });
  button("Add to Confluence").click();
  const parent = await waitFor(() => {
    const input = document.querySelector<HTMLInputElement>('dialog input[role="combobox"]');
    if (!input) throw new Error("No parent field");
    return input;
  });
  parent.focus();
  fill(parent, "weekly");
  await waitFor(() => expect(text('dialog [role="listbox"]')).toMatch(/^Weekly notes/));
  document.querySelector<HTMLElement>('dialog [role="option"]')!.click();
  await waitFor(() => expect(parent.value).toBe("Weekly notes"));
  button("Add and review").click();
  await waitFor(() => expect(location.hash).toBe("#/confluence/Overview/Weekly%20notes/search.md"));
  await waitFor(() => button("Make 1 change"));
  expect(sent.mock.calls).toEqual([
    ["/__mock/mirror/add", { path: "Plans/search.md", under: "confluence/Overview/Weekly notes.md", underId: "501" }],
    ["/__mock/mirror/bulk/plan", { folder: "confluence/Overview/Weekly notes/search" }],
  ]);
  expect(selected()).toBe("Confluence");
  vi.stubGlobal("fetch", transport);
  button("Make 1 change").click();
  await waitFor(() => expect(dialog()).toContain("1 change made in Confluence."));
  button("Done").click();
});

test("empty My docs explains how to make a linked copy of the open Confluence page", async () => {
  await open(week, "Week 52");
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const response = await transport(url, init);
    if (!url.endsWith("/tree")) return response;
    const data = await response.json();
    return Response.json({ ...data, docs: data.docs.filter((doc: { path: string }) => doc.path.startsWith("confluence/")) });
  });
  try {
    await arrive("synced");
    tab("My docs").click();
    await waitFor(() => expect(text(".library nav")).toContain("Copy to My docs"));
    expect(text(".library nav")).toContain("Update original");
    (await waitFor(() => button("Import a page or folder"))).click();
    await waitFor(() => button("Import"));
    button("Cancel").click();
  } finally {
    vi.stubGlobal("fetch", transport);
    await arrive("synced");
    tab("Confluence").click();
  }
});

test("a page can be copied to My docs, and the copy opens there", async () => {
  await open(week, "Week 52");
  expect(text("header")).toContain("Copy to My docs");
  expect(button("Copy for Confluence").title).toContain("clipboard");
  button("Document menu").click();
  await waitFor(() => expect(text("header .popup")).toContain("Copy to My docs"));
  button("Document menu").click();
  await waitFor(() => expect(document.querySelector("header .popup")).toBeNull());
  button("Copy to My docs").click();
  await waitFor(() => expect(location.hash).toBe("#/Week%2052.md"));
  await waitFor(() => expect(selected()).toBe("My docs"));
  await waitFor(() => button("Update original"));
  button("Replace original…");
  expect(text("header")).not.toContain("Copy to My docs");
  expect(text(".toast")).toBe("Copied to My docs");
});

test("changes made here are counted, marked in the tree and reviewed before they go up", async () => {
  await arrive("changed");
  tab("Confluence").click();
  await waitFor(() => expect(text(".space")).toContain("2 changes made here"));
  const edited = [...document.querySelectorAll(".library nav a")].find((item) => item.textContent === "Reading list");
  expect(edited?.querySelector('[role="img"][aria-label="Changed here"]')).toBeTruthy();
  button("Review").click();
  await waitFor(() => button("Make 2 changes"));
  expect(dialog()).toContain("Refunds");
  button("Cancel").click();
});

test("turning syncing off says so, and nothing can be sent until it is on again", async () => {
  await open("confluence/Overview/Reading list.md", "Reading list");
  const toggle = document.querySelector<HTMLElement>('[role="switch"]')!;
  expect(toggle.ariaLabel ?? toggle.getAttribute("aria-label")).toBe("Synced");
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  toggle.click();
  await waitFor(() => expect(text(".space")).toContain("Not synced: nothing comes in or goes out"));
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(text("header")).toContain("Not synced");
  for (const label of ["Review", "Update page", "Sync now"]) expect(() => button(label)).toThrow();
  toggle.click();
  await waitFor(() => expect(text(".space")).toContain("Synced just now"));
  await waitFor(() => button("Update page"));
});

test("taking Confluence’s version says where mine goes before it happens", async () => {
  await arrive("conflict");
  await open(week, "Week 52");
  await waitFor(() => expect(text(".conflicts")).toContain("Edited here and in Confluence."));
  button("Use Confluence’s version of Week 52").click();
  await waitFor(() => expect(dialog()).toContain(".galley/trash"));
  expect(text("article")).toContain("wrote it up");
  document.querySelector<HTMLElement>("dialog .danger")!.click();
  await waitFor(() => expect(document.querySelector(".conflicts")).toBeNull());
  expect(document.querySelector("dialog")).toBeNull();
});

test("a sync that failed says what went wrong and offers to try again", async () => {
  await arrive("error");
  await waitFor(() => expect(text(".space [role=alert]")).toContain("Check your connection."));
  button("Try again").click();
  await waitFor(() => expect(text(".space")).toContain("Synced just now"));
  expect(document.querySelector(".space [role=alert]")).toBeNull();
});

test("a new page goes under the page that is open, and a new doc stays out of Confluence", async () => {
  await open("confluence/Overview/Weekly notes.md", "Weekly notes");
  const name = () => document.querySelector<HTMLInputElement>('dialog input[name="name"]')!;
  button("New document").click();
  await waitFor(() => expect(name()).toBeTruthy());
  fill(name(), "Week 1");
  button("Create document").click();
  await waitFor(() => expect(location.hash).toBe("#/confluence/Overview/Weekly%20notes/Week%201.md"));
  await waitFor(() => expect(document.querySelector("dialog")).toBeNull());
  tab("My docs").click();
  button("New document").click();
  await waitFor(() => expect(name()).toBeTruthy());
  expect(document.querySelector<HTMLInputElement>('dialog input[name="folder"]')?.value).toBe("");
  button("Cancel").click();
});

test("a doc that finishes opening leaves the new document dialog, and what was typed in it, alone", async () => {
  await open("confluence/Overview/Weekly notes.md", "Weekly notes");
  button("New document").click();
  const name = await waitFor(() => document.querySelector<HTMLInputElement>('dialog input[name="name"]') ?? expect.fail("no dialog"));
  fill(name, "Half typed");
  location.hash = "#/confluence/Overview.md";
  await waitFor(() => expect(document.title).toContain("Overview"));
  expect(document.querySelector<HTMLInputElement>('dialog input[name="name"]')?.value).toBe("Half typed");
  button("Cancel").click();
});

test("a doc sent to the trash is followed by one from the same view", async () => {
  await open("confluence/Overview/Weekly notes/Week 1.md", "Week 1");
  tab("Confluence").click();
  button("Document menu").click();
  (await waitFor(() => button("Move to trash"))).click();
  await waitFor(() => expect(dialog()).toContain(".galley/trash"));
  button("Move to trash").click();
  await waitFor(() => expect(location.hash).toBe("#/confluence/Overview.md"));
  expect(selected()).toBe("Confluence");
});

test("text that is still being typed is saved before the doc moves", async () => {
  await connect();
  await open("Plans/migration.md", "Database migration");
  button("Edit").click();
  await waitFor(() => expect(document.querySelector(".cm-content")).toBeTruthy());
  const { EditorView } = await import("@codemirror/view");
  const editor = EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-content")!)!;
  button("Add to Confluence").click();
  await waitFor(() => button("Add and review"));
  editor.dispatch({ changes: { from: editor.state.doc.length, insert: "\n\nTyped just now." } });
  document.querySelector<HTMLElement>('dialog [role="option"]')!.click();
  await waitFor(() => expect(button("Add and review").disabled).toBe(false));
  button("Add and review").click();
  await waitFor(() => expect(location.hash).toBe("#/confluence/migration.md"));
  await waitFor(() => expect(text("article")).toContain("Typed just now."));
  await waitFor(() => expect(button("Cancel").disabled).toBe(false));
  button("Cancel").click();
  await waitFor(() => expect(dialog()).toBe(""));
});

test("background progress pauses review everywhere while navigation and local copies stay available", async () => {
  await connect();
  await arrive("moved");
  tab("Confluence").click();
  await waitFor(() => button("Keep Week 52 where it is here"));
  await open("confluence/Overview/Projects/Refunds.md", "Refunds");
  await waitFor(() => button("Review changes"));
  progress(true);
  try {
    await waitFor(() => expect(button("Sync now").disabled).toBe(true));
    for (const action of ["Review", "Bulk sync", "Keep Week 52 where it is here"]) expect(button(action).disabled).toBe(true);
    expect(() => button("Review changes")).toThrow();
    await openActions();
    await waitFor(() => expect(dialog()).toContain("Turn syncing off"));
    for (const action of ["Sync now", "Bulk sync", "Review changes"]) expect(dialog()).not.toContain(action);
    expect(dialog()).toContain("Copy to My docs");
    expect(dialog()).toContain("Show My docs");
  } finally {
    document.querySelector<HTMLButtonElement>('dialog [aria-label="Close"]')?.click();
    progress(false);
  }
  await waitFor(() => expect(button("Review").disabled).toBe(false));
  button("Review changes");
  key("r");
  await waitFor(() => button("Make 2 changes"));
  button("Cancel").click();
});

test("a running mirror ignores sync and review shortcuts but still allows turning syncing off", async () => {
  await connect();
  await arrive("syncing");
  await open(week, "Week 52");
  await waitFor(() => expect(button("Sync now").disabled).toBe(true));
  const fetch = vi.fn(transport);
  vi.stubGlobal("fetch", fetch);
  try {
    key("s");
    key("r");
    await new Promise<void>((done) => setImmediate(done));
    expect(document.querySelector("dialog")).toBeNull();
    expect(fetch.mock.calls.filter(([, request]) => request?.method === "POST")).toEqual([]);
    await openActions();
    await waitFor(() => expect(dialog()).toContain("Turn syncing off"));
    expect(dialog()).not.toContain("Review changes for Confluence");
    button("Turn syncing off").click();
    await waitFor(() => expect(button("Synced").getAttribute("aria-checked")).toBe("false"));
  } finally {
    vi.stubGlobal("fetch", transport);
    document.querySelector<HTMLButtonElement>('dialog [aria-label="Close"]')?.click();
  }
});

test("a manual sync can be turned off while waiting for the server", async () => {
  await connect();
  await arrive("changed");
  tab("Confluence").click();
  await waitFor(() => expect(button("Sync now").disabled).toBe(false));
  let release!: () => void;
  const waiting = new Promise<void>((done) => { release = done; });
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const response = await transport(url, init);
    if (url.endsWith("/mirror/sync")) await waiting;
    return response;
  });
  vi.stubGlobal("fetch", fetch);
  try {
    button("Sync now").click();
    await waitFor(() => expect(button("Sync now").disabled).toBe(true));
    expect(button("Synced").getAttribute("aria-disabled")).not.toBe("true");
    button("Synced").click();
    await waitFor(() => expect(fetch.mock.calls.some(([url]) => url.endsWith("/mirror/synced"))).toBe(true));
  } finally {
    release();
    vi.stubGlobal("fetch", transport);
  }
  await waitFor(() => expect(text(".space")).toContain("Not synced: nothing comes in or goes out"));
});

test("a page deleted in Confluence asks whether to delete it here too, and can be put back after a review", async () => {
  await arrive("gone");
  await open(week, "Week 52");
  await waitFor(() => expect(text(".conflicts")).toContain("deleted in Confluence"));
  expect(text(".conflicts")).not.toContain("Update page");
  button("Page deleted…").click();
  await waitFor(() => expect(dialog()).toContain("Do you want to delete it too?"));
  expect(dialog()).toContain(".galley/trash");
  button("Put it back").click();
  await waitFor(() => expect(dialog()).toContain("Review added documents"));
  await waitFor(() => button("Make 1 change"));
  expect(dialog()).toContain("New pages");
  button("Make 1 change").click();
  await waitFor(() => expect(dialog()).toContain("1 change made in Confluence."));
  expect(document.querySelector(".conflicts")).toBeNull();
  button("Done").click();
});

test("a page deleted in Confluence goes away here only after the reader agrees", async () => {
  await arrive("gone");
  await open(week, "Week 52");
  await waitFor(() => button("Choose what happens to Week 52"));
  button("Choose what happens to Week 52").click();
  await waitFor(() => expect(dialog()).toContain("Do you want to delete it too?"));
  button("Decide later").click();
  await waitFor(() => expect(document.querySelector("dialog")).toBeNull());
  expect(text("article")).toContain("retry work");
  button("Choose what happens to Week 52").click();
  await waitFor(() => button("Delete here too"));
  button("Delete here too").click();
  await waitFor(() => expect(document.querySelector(".conflicts")).toBeNull());
  await waitFor(() => expect(text("main [role=alert]")).toContain("not in Confluence any more"));
});
