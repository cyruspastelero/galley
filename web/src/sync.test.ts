// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { expect } from "vitest";
import { confluence } from "./confluence";
import { button, test, waitFor } from "./testDesk";

const dialog = () => document.querySelector("dialog")?.textContent ?? "";

test("asks to connect before anything else", async () => {
  button("Push to Confluence").click();
  await waitFor(() => expect(dialog()).toContain("Connect to Confluence first."));
  button("Connect");
  button("Cancel").click();
  await waitFor(() => expect(document.querySelector("dialog")).toBeNull());
});

test("copies the personal space here and says what is missing", async () => {
  await confluence.connect("example.atlassian.net", "reader@example.test", "mock-only-value");
  button("Import from Confluence").click();
  (await waitFor(() => button("Import"))).click();
  await waitFor(() => expect(dialog()).toContain("Copied here. Kept in Confluence, not editable here: mentions"));
  button("Open in My docs").click();
  await waitFor(() => expect(document.querySelector("dialog")).toBeNull());
  await waitFor(() => button("Update original"));
  button("Replace original…");
});

test("shows every change, and says how many pages it deletes, before it pushes", async () => {
  button("Push to Confluence").click();
  const push = await waitFor(() => button("Make 2 changes, delete 1"));
  for (const text of ["Moved plan", "Under Archive", "Old plan", "Someone edited this page."]) expect(dialog()).toContain(text);
  push.click();
  await waitFor(() => expect(dialog()).toContain("2 changes made in Confluence."));
});
