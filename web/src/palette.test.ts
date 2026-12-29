// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { expect } from "vitest";
import { button, fill, openActions, test, waitFor } from "./testDesk";

test("Enter in Actions does not also press a button in the dialog it opens", async () => {
  await openActions();
  await waitFor(() => expect(document.querySelector("dialog input")).toBeTruthy());
  const input = document.querySelector<HTMLInputElement>("dialog input")!;
  fill(input, "Move to trash");
  await waitFor(() => expect(document.querySelectorAll('dialog [role="option"]')).toHaveLength(1));
  const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  input.dispatchEvent(enter);
  expect(enter.defaultPrevented).toBe(true);
  await waitFor(() => expect(document.querySelector("dialog h2")?.textContent).toBe("Move to trash"));
  button("Cancel").click();
});
