// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, expect, vi } from "vitest";
import { DocTree } from "./DocTree";
import { scene } from "./mock";
import { button, Events, test, waitFor } from "./testDesk";

const row = (title: string) => button("Copy link or path for " + title).closest(".tree-row")!;

beforeAll(async () => {
  scene("changed");
  Events.stream.onmessage?.({ data: JSON.stringify({ type: "mirror", path: "" }) });
  button("Confluence").click();
  await waitFor(() => row("Old plans"));
});

test("a parent page, plain folder, leaf and empty folder are siblings under Overview", () => {
  const group = row("Overview").parentElement!.querySelector(":scope > ul");
  expect(group).toBeTruthy();
  expect([...group!.querySelectorAll(":scope > li > .tree-row")]).toEqual([
    row("Weekly notes"), row("Projects 2026"), row("Reading list"), row("Old plans"),
  ]);
  expect(row("Week 52").closest("ul")?.parentElement).toBe(row("Weekly notes").parentElement);
  expect(row("Reading list").querySelector('[aria-label="Changed here"]')).toBeTruthy();
  expect(row("Old plans").textContent).toContain("Empty");
  for (const title of ["Reading list", "Old plans"]) expect(row(title).querySelector("[aria-expanded]")).toBeNull();
});

test("the disclosure for a parent page leaves its document and copy actions available", async () => {
  const before = location.hash;
  const collapse = button("Collapse Weekly notes");
  collapse.focus();
  collapse.click();
  await waitFor(() => expect(button("Expand Weekly notes")).toBe(document.activeElement));
  expect(() => row("Week 52")).toThrow();
  expect(row("Weekly notes").querySelector("a")?.hash).toBe("#/confluence/Overview/Weekly%20notes.md");
  expect(location.hash).toBe(before);
  button("Expand Weekly notes").click();
  await waitFor(() => row("Week 52"));
  button("Projects 2026").click();
  await waitFor(() => expect(button("Projects 2026").getAttribute("aria-expanded")).toBe("false"));
  expect(() => row("Refunds")).toThrow();
  expect(row("Reading list")).toBeTruthy();
  expect(location.hash).toBe(before);
});

test("changing routes reveals the current page or folder once, even under a collapsed parent", async () => {
  const scroll = vi.mocked(Element.prototype.scrollIntoView);
  const folder = button("Projects 2026");
  if (folder.getAttribute("aria-expanded") === "true") folder.click();
  await waitFor(() => expect(folder.getAttribute("aria-expanded")).toBe("false"));
  scroll.mockClear();
  folder.focus();
  location.hash = "#/confluence/Overview/Projects/Refunds.md";
  await waitFor(() => expect(row("Refunds").querySelector("a")?.getAttribute("aria-current")).toBe("page"));
  expect(scroll.mock.instances).toContain(row("Refunds").querySelector("a"));
  expect(document.activeElement).toBe(folder);

  scroll.mockClear();
  folder.click();
  await waitFor(() => expect(folder.getAttribute("aria-expanded")).toBe("false"));
  folder.click();
  await waitFor(() => row("Refunds"));
  expect(scroll).not.toHaveBeenCalled();
  scroll.mockClear();
  location.hash = "#/confluence/Overview/Archive/";
  await waitFor(() => expect(row("Old plans").hasAttribute("data-selected")).toBe(true));
  expect(scroll.mock.instances).toContain(row("Old plans"));
  expect(scroll).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
});

test("an empty route does not select every file with no folder target", () => {
  const page = { title: "Notes", path: "notes.md", modifiedAt: "", status: null };
  const tree = createElement(DocTree, {
    root: "", path: "", select: vi.fn(), reference: vi.fn(), folds: { isOpen: () => true, set: vi.fn(), setAll: vi.fn() },
    items: [{ ...page, page, folder: "", children: [] }],
  });
  expect(renderToStaticMarkup(tree)).not.toContain("data-selected");
});
