// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { expect } from "vitest";
import { button, fill, test, waitFor } from "./testDesk";

const rows = () => [...document.querySelectorAll(".library .tree-row > a:first-of-type")].map((row) => row.textContent);
const expanded = () => document.querySelectorAll('.library .tree-row [aria-expanded="true"]').length;

test("one click collapses every folder, and the open document stays open", async () => {
  expect(expanded()).toBeGreaterThan(1);
  const before = location.hash;
  button("Collapse all folders").click();
  await waitFor(() => expect(expanded()).toBe(0));
  expect(rows()).toContain("Engineering");
  expect(rows()).not.toContain("Webhook delivery");
  expect(location.hash).toBe(before);
  expect(document.querySelector("article h1")?.textContent).toBe("Webhook delivery");
});

test("folders stay collapsed after a search and after a look at Confluence", async () => {
  const search = document.querySelector<HTMLInputElement>('.library input')!;
  fill(search, "rate");
  await waitFor(() => expect(() => button("Expand all folders")).toThrow());
  fill(search, "");
  await waitFor(() => button("Expand Runbooks"));
  button("Confluence").click();
  await waitFor(() => expect(() => button("Expand Runbooks")).toThrow());
  button("My docs").click();
  await waitFor(() => button("Expand Runbooks"));
});

test("opening one folder leaves the others collapsed, and all of them can open again", async () => {
  button("Expand Runbooks").click();
  await waitFor(() => button("Collapse Runbooks"));
  button("Expand Plans");
  button("Collapse all folders").click();
  await waitFor(() => button("Expand Runbooks"));
  button("Expand all folders").click();
  await waitFor(() => button("Collapse Runbooks"));
  button("Collapse Plans");
  button("Collapse Engineering");
});
