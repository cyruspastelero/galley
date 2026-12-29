// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { readFileSync } from "node:fs";
import { URL as FileURL } from "node:url";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { confluence } from "./confluence";
import { edit } from "./mock";
import { button, Events, test, transport, waitFor } from "./testDesk";

const path = "Engineering.md";
const url = "https://example.atlassian.net/wiki/pages/100";
const queries: URLSearchParams[] = [];
const sent: Record<string, unknown>[] = [];
let changed = false;
let unavailable = false;
const dialog = () => document.querySelector("dialog");
const text = () => dialog()?.textContent ?? "";
function action(label: string) {
  const found = [...document.querySelectorAll<HTMLButtonElement>("dialog button")].find((item) => item.textContent === label);
  if (!found) throw new Error("Missing review button " + label);
  return found;
}
async function review(label = "Update page") {
  button(label).click();
  await waitFor(() => expect(document.querySelector("dialog .page-comparison")).toBeTruthy());
}

beforeEach(async () => {
  await confluence.connect("example.atlassian.net", "reader@example.test", "mock-only-value");
  await transport("/__mock/scene?name=replace-names");
  location.hash = "#/" + path;
  await waitFor(() => button("Update page"));
  changed = false;
  unavailable = false;
  sent.length = 0;
  queries.length = 0;
  vi.stubGlobal("fetch", async (request: string, init?: RequestInit) => {
    if (request.includes("/confluence/compare?")) {
      queries.push(new URL(request, location.href).searchParams);
      if (unavailable) return Response.json({ error: "Cannot read the page." }, { status: 403 });
      return Response.json({
        before: "Live wording", after: "Proposed wording", beforeTitle: "Engineering", afterTitle: "Engineering",
        version: 11 + queries.length, url, notes: ["Check the linked file."], approval: "review-" + queries.length,
      });
    }
    if (init?.method === "POST") {
      sent.push(JSON.parse(String(init.body)));
      if (changed) {
        changed = false;
        return Response.json({ error: "The page changed.", code: "plan-changed" }, { status: 409 });
      }
      if (request.endsWith("/publish")) return Response.json({ title: "Engineering", created: false, url, isAuthor: true, personName: "Alex", notes: [] });
    }
    return transport(request, init);
  });
});
afterEach(async () => {
  dialog()?.querySelector<HTMLButtonElement>('[aria-label="Close"]')?.click();
  document.querySelector<HTMLButtonElement>('[aria-label="Close publish panel"]')?.click();
  await waitFor(() => expect(document.querySelector("dialog, .kit.publish")).toBeNull());
  vi.stubGlobal("fetch", transport);
});

test("Update opens the current comparison and sends only the version reviewed after a stale result", async () => {
  changed = true;
  await review();
  expect(Object.fromEntries(queries[0]!)).toEqual({ path, mode: "update" });
  expect(text()).toContain("Confluence v12");
  expect(text()).toContain("Live wording");
  expect(text()).toContain("Proposed wording");
  expect(text()).toContain("Check the linked file.");
  expect(sent).toHaveLength(0);
  action("Update page").click();
  (await waitFor(() => action("Review again"))).click();
  await waitFor(() => expect(text()).toContain("Confluence v13"));
  expect(sent).toMatchObject([{ path, comparison: "review-1" }]);
  action("Update page").click();
  await waitFor(() => expect(document.querySelector(".publish")?.textContent).toContain("Page updated"));
  expect(sent).toMatchObject([{ comparison: "review-1" }, { comparison: "review-2" }]);
  expect(sent.every((body) => !("sourceKey" in body))).toBe(true);
});

test("changes on disk invalidate the comparison without sending the newer document", async () => {
  await review();
  edit(path, "# Engineering\n\nA change from another editor.\n");
  Events.stream.onmessage?.({ data: JSON.stringify({ type: "changed", path }) });
  await waitFor(() => action("Review again"));
  expect(() => action("Update page")).toThrow();
  action("Review again").click();
  await waitFor(() => expect(text()).toContain("Confluence v13"));
  expect(sent).toHaveLength(0);
  action("Cancel").click();
  await waitFor(() => expect(dialog()).toBeNull());
  expect(document.activeElement).toBe(button("Review changes"));
  button("Review changes").click();
  await waitFor(() => expect(text()).toContain("Confluence v14"));
  expect(sent).toHaveLength(0);
});

test("a repeated Enter or the second click of a double click cannot approve an update", async () => {
  await review();
  const update = action("Update page");
  const held = new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
  update.dispatchEvent(held);
  expect(held.defaultPrevented).toBe(true);
  update.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
  await new Promise((done) => setImmediate(done));
  expect(sent).toHaveLength(0);
  expect(dialog()).toBeTruthy();
  update.click();
  update.click();
  await waitFor(() => expect(document.querySelector(".publish")?.textContent).toContain("Page updated"));
  expect(sent).toHaveLength(1);
});

test("the publish panel is hidden behind a review and visible again when it closes", async () => {
  const sheet = document.createElement("style");
  sheet.textContent = readFileSync(new FileURL("review-changes.css", import.meta.url), "utf8");
  document.head.appendChild(sheet);
  try {
    await review();
    const panel = document.querySelector<HTMLElement>(".kit.publish")!;
    expect(getComputedStyle(panel).display).toBe("none");
    action("Cancel").click();
    await waitFor(() => expect(dialog()).toBeNull());
    expect(getComputedStyle(panel).display).not.toBe("none");
    expect(document.activeElement).toBe(button("Review changes"));
  } finally {
    sheet.remove();
  }
});

test("cancelling a replacement returns keyboard focus to the original control", async () => {
  const open = button("Replace");
  open.focus();
  await review("Replace");
  action("Cancel").focus();
  action("Cancel").click();
  await waitFor(() => expect(dialog()).toBeNull());
  expect(document.activeElement).toBe(open);
  expect(sent).toHaveLength(0);
});

test("failed comparisons offer a retry without an update or a writable fallback", async () => {
  unavailable = true;
  button("Update page").click();
  await waitFor(() => expect(text()).toContain("Cannot read the page."));
  expect(() => action("Update page")).toThrow();
  expect(document.querySelector(".publish .picker")).toBeNull();
  unavailable = false;
  action("Review again").click();
  await waitFor(() => action("Update page"));
  expect(sent).toHaveLength(0);
});

test("Replace compares first, then asks about consequences and sends both approvals", async () => {
  await review("Replace");
  expect(Object.fromEntries(queries[0]!)).toEqual({ path, mode: "replace" });
  expect(() => action("Replace the page")).toThrow();
  action("Review replacement").click();
  await waitFor(() => expect(text()).toContain("What is lost"));
  action("Back to changes").click();
  await waitFor(() => expect(text()).toContain("Confluence v13"));
  action("Review replacement").click();
  const confirm = await waitFor(() => action("Replace the page"));
  expect(sent).toHaveLength(0);
  await new Promise((done) => setTimeout(done, 550));
  confirm.click();
  await waitFor(() => expect(sent).toMatchObject([{ path, approval: expect.any(String), comparison: "review-2" }]));
});
