import { expect, test } from "vitest";
import { changes, route, filePath, reconcile, localLink, type Draft } from "./model";

test("inserting a block leaves later keys alone and counts duplicate occurrences", () => {
  expect(changes(["a", "b", "a"], ["x", "a", "b", "a", "a"])).toEqual([0, 4]);
  expect(changes(undefined, ["a"])).toEqual([]);
});

test("marks moved instructions without marking the surrounding blocks", () => {
  const before = ["start", "one", "two", "three", "end"];
  expect(changes(before, ["start", "two", "three", "one", "end"])).toEqual([3]);
  expect(changes(before, ["new", ...before])).toEqual([0]);
});

test("hash links preserve spaces, nested folders and literal percent signs", () => {
  expect(route("#/a/b%20%25%23.md")).toBe("a/b %#.md");
  expect(route("#/%")).toBe("");
  expect(filePath(" a/b ", " name ")).toBe("a/b/name.md");
  expect(filePath("../", "doc")).toBeNull();
  expect(filePath("a", "/name")).toBeNull();
});

test("shareable links include the workspace and preserve folders without carrying a private launch key", () => {
  const url = new URL("http://127.0.0.1:3017/?open#key=fake");
  const workspace = "1234567890abcdef12345678";
  expect(localLink(workspace, "space/Résumé #1%/", url.origin)).toBe(
    "http://127.0.0.1:3017/?workspace=1234567890abcdef12345678#/space/R%C3%A9sum%C3%A9%20%231%25/",
  );
  expect(localLink(workspace, "", url.origin)).toBe(url.origin + "/?workspace=" + workspace + "#/");
  expect(localLink(workspace, "what's new).md", url.origin)).toContain("#/what%27s%20new%29.md");
});

test("a save response advances the hash without dropping more recent keystrokes", () => {
  const draft: Draft = { text: "second", base: "old" };
  expect(reconcile(draft, "first", "new")).toEqual({ text: "second", base: "new" });
  expect(reconcile(draft, "second", "new")).toBeNull();
});
