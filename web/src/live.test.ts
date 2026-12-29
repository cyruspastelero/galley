// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { expect, vi } from "vitest";
import { api } from "./api";
import { button, Events, path, test, waitFor } from "./testDesk";

const event = (data: object) => Events.stream.onmessage?.({ data: JSON.stringify(data) });
const report = (agent: string, line: number | null, file = path) =>
  ({ agent, line, path: file, expiresAt: Date.now() + 120_000 });
const send = (...activity: object[]) => event({ type: "activity", path: "", activity });
const recent = () => document.querySelector(".live-recent");
const list = () => [...document.querySelectorAll<HTMLAnchorElement>(".live-entry")];
const active = () => list().map((row) => row.textContent);
const other = "Plans/migration.md";
const panel = () => button("Live edits");
const open = async () => {
  if (panel().getAttribute("aria-expanded") !== "true") panel().click();
  await waitFor(() => expect(panel().getAttribute("aria-expanded")).toBe("true"));
};

test("only subscribes to live reports for the loaded workspace", () => {
  const query = new URL(Events.stream.url, location.href).searchParams;
  expect(query.get("workspace")).toBe("1234567890abcdef12345678");
});

test("shows who is working where without reloading the library or moving the reader", async () => {
  const tree = vi.spyOn(api, "tree");
  const read = vi.spyOn(api, "doc");
  const reader = document.querySelector(".reader")!;
  reader.scrollTop = 191;
  try {
    send(report("Codex", 9), report("Claude", 5, other));
    await waitFor(() => expect(list()).toHaveLength(2));
    expect(active()[0]).toContain("Codex");
    expect(active()[0]).toContain("Webhook delivery");
    expect(active()[0]).toContain("Line 9");
    expect(active()[1]).toContain("Database migration");
    expect(active()[1]).toContain("Plans");
    for (let line = 1; line <= 20; line++) send(report("Codex", line), report("Claude", 7));
    await waitFor(() => expect(active()[0]).toContain("Line 20"));
    expect(active()[1]).toContain("Line 7");
    expect(location.hash).toBe("#/" + path);
    expect(reader.scrollTop).toBe(191);
    expect(document.querySelector(".marked, .cm-content")).toBeNull();
    expect(tree).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  } finally {
    tree.mockRestore();
    read.mockRestore();
    send();
  }
});

test("the closed library still signals active edits without taking over the reader", async () => {
  button("Hide library").click();
  const show = await waitFor(() => button("Show library"));
  try {
    send(report("Codex", 9), report("Claude", 5, other));
    await waitFor(() => expect(show.getAttribute("aria-description")).toBe("2 live edits"));
    expect(document.querySelector(".library")).toBeNull();
    send();
    await waitFor(() => expect(show.hasAttribute("aria-description")).toBe(false));
  } finally {
    show.click();
    await waitFor(panel);
  }
});

test("a focused report survives other agents leaving and returns focus to the toggle when it ends", async () => {
  send(report("Codex", 9), report("Claude", 5, other));
  await open();
  await waitFor(() => expect(list()).toHaveLength(2));
  list()[1]!.focus();
  send(report("Claude", 3, other));
  await waitFor(() => expect(active()[0]).toContain("Claude"));
  expect(list()).toHaveLength(1);
  expect(document.activeElement === list()[0]).toBe(true);
  send();
  await waitFor(() => expect(list()).toHaveLength(0));
  expect(document.activeElement === panel()).toBe(true);
});

test("rejects malformed and stale reports and clears an abandoned report locally", async () => {
  await open();
  const row = report("Codex", null);
  send(row);
  await waitFor(() => expect(active()[0]).toContain("Codex"));
  expect(active()[0]).not.toContain("Line");
  send({ ...row, agent: "<unsafe>" });
  send({ ...row, path: "../secret.md" });
  send({ ...row, line: -1 });
  send(...Array(65).fill(row));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(active()).toHaveLength(1);
  expect(active()[0]).toContain("Codex");
  send({ ...row, expiresAt: Date.now() - 10 }, { ...row, agent: "Editor", expiresAt: Date.now() + 350 });
  await waitFor(() => expect(active()[0]).toContain("Editor"));
  expect(active()).toHaveLength(1);
  await waitFor(() => expect(active()).toHaveLength(0));
});

test("clicking a report opens its saved block without opening the editor or changing the URL format", async () => {
  send(report("Codex", 5, other));
  await open();
  await waitFor(() => expect(active()[0]).toContain("Line 5"));
  expect(list()[0]?.hash).toBe("#/" + other);
  const scroll = vi.mocked(Element.prototype.scrollIntoView);
  scroll.mockClear();
  list()[0]!.click();
  await waitFor(() => expect(document.querySelector("article h1")?.textContent).toBe("Database migration"));
  expect(location.hash).toBe("#/" + other);
  await waitFor(() => expect(scroll.mock.contexts.some((node) =>
    (node as Element)?.closest?.(".block")?.textContent?.includes("Confirm the owner"))).toBe(true));
  expect(document.querySelector(".cm-content")).toBeNull();
  send();
  await waitFor(() => expect(document.querySelector(".live-marker")).toBeNull());
});

test("a report jumps to the latest saved copy when the previous version is still cached", async () => {
  location.hash = "#/" + other;
  await waitFor(() => expect(document.querySelector("article h1")?.textContent).toBe("Database migration"));
  const original = await api.doc(path);
  const markdown = original.markdown + "\n\nA new paragraph near the end.";
  await api.save(path, markdown, original.hash);
  send(report("Codex", markdown.split("\n").length));
  await open();
  await waitFor(() => expect(list()[0]?.hash).toBe("#/" + path));
  const scroll = vi.mocked(Element.prototype.scrollIntoView);
  scroll.mockClear();
  list()[0]!.click();
  await waitFor(() => expect(document.querySelector("article")?.textContent).toContain("A new paragraph"));
  expect(scroll.mock.contexts.some((node) => (node as Element)?.closest?.(".block")?.textContent?.includes("A new paragraph"))).toBe(true);
  send();
});

test("a report ending while its document opens cannot pull the reader to a stale position", async () => {
  const file = "Plans/search.md";
  const doc = await api.doc(file);
  let finish!: () => void;
  const request = new Promise<typeof doc>((resolve) => { finish = () => resolve(doc); });
  const read = vi.spyOn(api, "doc").mockReturnValueOnce(request);
  try {
    send(report("Editor", 5, file));
    await open();
    await waitFor(() => expect(list()[0]?.hash).toBe("#/" + file));
    list()[0]!.click();
    await waitFor(() => expect(read).toHaveBeenCalledWith(file));
    send();
    await waitFor(() => expect(list()).toHaveLength(0));
    const scroll = vi.mocked(Element.prototype.scrollIntoView);
    scroll.mockClear();
    finish();
    await waitFor(() => expect(document.querySelector("article h1")?.textContent).toBe("Search rollout"));
    expect(scroll.mock.contexts.some((node) => (node as Element)?.closest?.(".block"))).toBe(false);
  } finally {
    finish();
    read.mockRestore();
  }
});

test("a disk change has no named writer and a removed file leaves recent changes", async () => {
  await open();
  Events.stream.change();
  await waitFor(() => expect(recent()?.textContent).toContain("Webhook delivery"));
  expect(recent()?.textContent).toContain("Changed on disk");
  expect(recent()?.textContent).not.toContain("Codex");
  event({ type: "removed", path });
  await waitFor(() => expect(recent()).toBeNull());
});

test("losing the connection clears the last live snapshot immediately", async () => {
  send(report("Writer", 5, other));
  await open();
  await waitFor(() => expect(active()[0]).toContain("Writer"));
  Events.stream.onerror?.();
  await waitFor(() => expect(active()).toHaveLength(0));
  expect(document.querySelector("[role='alert']")?.textContent).toContain("Reconnecting");
});
