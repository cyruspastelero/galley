// @vitest-environment jsdom
import { expect, test } from "vitest";
import type { DocSummary } from "../../src/core/types";
import { ago, childFolder, firstDoc, moves, viewOf, type Mirror } from "./mirror";
import { tree } from "./tree";

const doc = (path: string, title = path): DocSummary => ({ path, title, modifiedAt: "2026-12-01", status: null });
const mirror = { folder: "confluence", order: ["confluence/b.md", "confluence/a.md"] } as Mirror;

test("a folder whose name only starts like the mirror's is in My docs", () => {
  expect(viewOf("confluence/a.md", mirror)).toBe("confluence");
  expect(viewOf("confluence-notes/a.md", mirror)).toBe("mine");
  expect(viewOf("confluence/a.md", null)).toBe("mine");
});

test("the time since the last sync reads like a person would say it", () => {
  const now = Date.parse("2026-12-28T12:00:00Z");
  expect(ago("2026-12-28T11:59:30Z", now)).toBe("just now");
  expect(ago("2026-12-28T11:58:00Z", now)).toBe("2 min ago");
  expect(ago("2026-12-28T09:00:00Z", now)).toBe("3 h ago");
  expect(ago("2026-12-28T12:00:09Z", now)).toBe("just now");
});

test("pages under a page go in the folder of the same name", () => {
  expect(childFolder("confluence/Plans.md")).toBe("confluence/Plans");
  expect(childFolder("confluence/Plans/index.md")).toBe("confluence/Plans");
  expect(childFolder("confluence/Plans")).toBe("confluence/Plans");
});

test("the first doc of a view is the first in Confluence's order", () => {
  const docs = [doc("confluence/a.md"), doc("confluence/b.md"), doc("z.md")];
  expect(firstDoc("confluence", docs, mirror)).toBe("confluence/b.md");
  expect(firstDoc("mine", docs, mirror)).toBe("z.md");
  expect(firstDoc("mine", [docs[0]!], mirror)).toBe("confluence/a.md");
});

test("pages and folders are mixed in Confluence's order, with new docs last", () => {
  const docs = ["new.md", "a.md", "Folder/one.md", "z.md", "z/child.md"].map((path) => doc("confluence/" + path));
  const order = ["z.md", "z/child.md", "Empty/", "Folder/one.md", "a.md"].map((path) => "confluence/" + path);
  const items = tree(docs, { prefix: "confluence/", order, folders: { "confluence/Folder": "A folder", "confluence/Empty": "Nothing yet" } });
  expect(items.map((item) => item.title)).toEqual(["confluence/z.md", "Nothing yet", "A folder", "confluence/a.md", "confluence/new.md"]);
  expect(items[0]?.children.map((item) => item.path)).toEqual(["confluence/z/child.md"]);
});

test("pages that moved are found by their id, also when two of them swap places", () => {
  expect(moves({ "a.md": "1", "b.md": "2", "c.md": "3" }, { "b.md": "1", "a.md": "2", "c.md": "3" })).toEqual([["a.md", "b.md"], ["b.md", "a.md"]]);
  expect(moves({ "a.md": "1" }, {})).toEqual([]);
});

test("without an order folders come first, as they always did", () => {
  const items = tree([doc("a.md"), doc("Plans/one.md")], { prefix: "" });
  expect(items.map((item) => item.path)).toEqual(["Plans", "a.md"]);
});
