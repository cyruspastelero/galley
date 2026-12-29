// @vitest-environment jsdom
import { expect, test } from "vitest";
import { holdPage, isHeld, onceFree } from "./address";

test("a doc that moved during an edit is followed only after the edit is over", () => {
  const went: string[] = [];
  const release = holdPage(() => {});
  onceFree(() => went.push("to its new place"));
  expect(went).toEqual([]);
  release();
  expect(went).toEqual(["to its new place"]);
  expect(isHeld()).toBe(false);
  release();
  expect(went).toHaveLength(1);
});
