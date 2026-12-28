import { expect, test } from "vitest";
import { changes, route, filePath, reconcile, type Draft } from "./model";

test("inserting a block leaves later keys alone and counts duplicate occurrences", () => {
  expect(changes(["a", "b", "a"], ["x", "a", "b", "a", "a"])).toEqual([0, 4]);
  expect(changes(undefined, ["a"])).toEqual([]);
});

test("hash links preserve spaces, nested folders and literal percent signs", () => {
  expect(route("#/a/b%20%25%23.md")).toBe("a/b %#.md");
  expect(route("#/%")).toBe("");
  expect(filePath(" a/b ", " name ")).toBe("a/b/name.md");
  expect(filePath("../", "doc")).toBeNull();
  expect(filePath("a", "/name")).toBeNull();
});

test("a save response advances the hash without dropping more recent keystrokes", () => {
  const draft: Draft = { text: "second", base: "old" };
  expect(reconcile(draft, "first", "new")).toEqual({ text: "second", base: "new" });
  expect(reconcile(draft, "second", "new")).toBeNull();
});
