// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { expect } from "vitest";
import { test, waitFor } from "./testDesk";

test("a draw.io part shows its picture and name, and stays a grey box without one", async () => {
  location.hash = "#/Plans/checkout-flow.md";
  await waitFor(() => expect(document.querySelector("article h1")?.textContent).toBe("Checkout flow"));
  const [drawing, ...others] = document.querySelectorAll("article .drawing");
  expect(others).toEqual([]);
  expect(drawing?.querySelector("img")?.alt).toBe("draw.io diagram: Checkout flow");
  expect(drawing?.querySelector("figcaption")?.textContent).toBe("Checkout flowEdited in Confluence");
  expect(document.querySelector("article .macro.kept")?.textContent).toBe("Drawio macro 2Shown in Confluence");
});
