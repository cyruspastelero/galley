import { expect, it } from "vitest";
import { locate } from "../src/cli/locate.js";

it("uses the current folder as the root for a file inside it", () => {
  expect(locate("plans/a.md", "/docs")).toEqual({ root: "/docs", path: "plans/a.md" });
});

it("uses the file's own folder when it is elsewhere or under a hidden folder", () => {
  expect(locate("../other/a.md", "/docs")).toEqual({ root: "/other", path: "a.md" });
  expect(locate(".claude/plans/a.md", "/docs")).toEqual({ root: "/docs/.claude/plans", path: "a.md" });
});
