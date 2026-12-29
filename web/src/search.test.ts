// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { afterEach, beforeAll, expect, vi } from "vitest";
import { api } from "./api";
import { edit, scene } from "./mock";
import { link } from "./model";
import { sessionFor } from "./proof";
import { button, Events, fill, test, waitFor } from "./testDesk";

const search = () => document.querySelector<HTMLInputElement>('.library input[type="search"]')!;
const results = () => [...document.querySelectorAll<HTMLAnchorElement>(".library .result")];
const selected = () => document.getElementById(search().getAttribute("aria-activedescendant") ?? "");
const item = (path: string) => results().find((row) => row.hash === link(path))!;
const payments = "confluence/Overview/Projects/Payment retries.md";
const manual = "Runbooks/release #2.md";
const guide = "Plans/guide.md";
const press = (key: string, init?: KeyboardEventInit) =>
  search().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
const refresh = () => Events.stream.onmessage?.({ data: JSON.stringify({ type: "mirror", path: "" }) });

beforeAll(async () => {
  scene("synced");
  edit(manual, "# Payment retries\n\nSend a test payment before release.");
  edit(guide, "# A guide\n\nBefore you begin.\n\n" + "İ ".repeat(180) + "Field (A+B)?\n\nAnother paragraph.");
  edit("Plans/a.md", "# Launch plan");
  edit("Plans/b.md", "# Launch plan");
  edit("Plans/brief.md", "---\nstatus: Draft\n---\n# Brief\n\nDraft the proposal together.");
  edit("Plans/cache.md", "# Cache\n\nFind this passage.");
  refresh();
  await waitFor(() => expect(document.querySelector('.library [title="Runbooks/release #2.md"]')).toBeTruthy());
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (document.querySelector("dialog")) button("Close").click();
  fill(search(), "");
  await waitFor(() => expect(results()).toHaveLength(0));
});

test("matching titles show the named parent folders, their source and a distinct highlighted excerpt", async () => {
  fill(search(), "PAYMENT");
  await waitFor(() => expect(item(payments)).toBeTruthy());
  expect(item(payments).textContent).toContain("Confluence / Overview / Projects 2026");
  expect(item(manual).textContent).toContain("My docs / Runbooks");
  expect(item(manual).textContent).not.toContain("# Payment retries");
  expect(item(manual).textContent).toContain("Send a test payment before release.");
  expect([...item(manual).querySelectorAll("mark")].map((element) => element.textContent)).toEqual(["Payment", "payment"]);
  expect(item(manual).title).toBe(manual);
  expect(item(manual).hash).toBe("#/Runbooks/release%20%232.md");
  expect(document.querySelector('.library [role="status"]')?.textContent).toContain(results().length + " results");
});

test("the keyboard follows the exact local link and Escape reveals the open page in the library", async () => {
  search().focus();
  fill(search(), "Payment retries");
  await waitFor(() => expect(results()).toHaveLength(2));
  expect(press("ArrowDown", { isComposing: true })).toBe(true);
  expect(selected()).toBeNull();
  press("ArrowDown");
  await waitFor(() => expect(selected()).toBe(results()[0]));
  expect(document.activeElement).toBe(search());
  press("ArrowUp");
  await waitFor(() => expect(selected()).toBe(results()[1]));
  const target = results()[1]!;
  expect(press("Enter")).toBe(false);
  await waitFor(() => expect(location.hash).toBe(target.hash));
  await waitFor(() => expect(item(target.title).getAttribute("aria-current")).toBe("page"));
  expect(press("Escape")).toBe(false);
  await waitFor(() => expect(search().value).toBe(""));
  expect(document.activeElement).toBe(search());
  await waitFor(() => expect(document.querySelector<HTMLAnchorElement>('.tree-row a[aria-current="page"]')?.hash).toBe(target.hash));
});

test("a title-only hit appears once and can be copied from search without navigating", async () => {
  fill(search(), "Weekly notes");
  const path = "confluence/Overview/Weekly notes.md";
  await waitFor(() => expect(item(path)).toBeTruthy());
  expect(item(path).textContent?.match(/Weekly notes/g)).toHaveLength(1);
  const before = location.hash;
  button("Copy link or path for Weekly notes").click();
  await waitFor(() => expect(document.querySelector("dialog code")?.textContent).toContain(path));
  expect(document.querySelector("dialog")?.textContent).toContain("Copy file path");
  expect(location.hash).toBe(before);
});

test("a filename match stays visible when the document has a different title", async () => {
  fill(search(), "release #2");
  await waitFor(() => expect(item(manual)).toBeTruthy());
  expect(item(manual).querySelector("mark")?.textContent).toBe("release #2");
  expect(item(manual).textContent).toContain("Payment retries");
});

test("documents with identical titles in the same folder show their distinct filenames", async () => {
  fill(search(), "Launch plan");
  await waitFor(() => expect(results()).toHaveLength(2));
  expect(item("Plans/a.md").textContent).toContain("Plans/a.md");
  expect(item("Plans/b.md").textContent).toContain("Plans/b.md");
});

test("Enter never falls back to the first result if an agent removes the chosen one", async () => {
  fill(search(), "Launch plan");
  await waitFor(() => expect(results()).toHaveLength(2));
  press("ArrowUp");
  await waitFor(() => expect(selected()).toBe(item("Plans/b.md")));
  const before = location.hash;
  await api.trash("Plans/b.md");
  refresh();
  await waitFor(() => expect(results()).toHaveLength(1));
  expect(selected()).toBeNull();
  const clicked = vi.fn();
  item("Plans/a.md").addEventListener("click", clicked);
  press("Enter");
  expect(clicked).not.toHaveBeenCalled();
  expect(document.querySelector(".search-results")?.textContent).toContain("Choose another document");
  expect(location.hash).toBe(before);
  press("ArrowDown");
  await waitFor(() => expect(selected()).toBe(item("Plans/a.md")));
  press("Enter");
  await waitFor(() => expect(location.hash).toBe(link("Plans/a.md")));
});

test("a body match opens at the relevant block and keeps an ordinary reusable local link", async () => {
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  fill(search(), "field (a+b)?");
  await waitFor(() => expect(item(guide)).toBeTruthy());
  const result = item(guide);
  expect(result.hash).toBe(link(guide));
  expect(result.querySelector(".excerpt mark")?.textContent).toBe("Field (A+B)?");
  expect(result.querySelector(".excerpt")!.textContent!.length).toBeLessThanOrEqual(90);
  press("Enter");
  await waitFor(() => expect(location.hash).toBe(link(guide)));
  const passage = await waitFor(() => {
    const block = document.querySelector('article [data-block="2"]');
    expect(block?.textContent).toContain("Field (A+B)?");
    expect(scroll.mock.instances).toContain(block);
    return block;
  });
  scroll.mockClear();
  item(guide).click();
  await waitFor(() => expect(scroll.mock.instances).toContain(passage));
});

test("a useful paragraph takes precedence over a matching status in front matter", async () => {
  fill(search(), "Draft");
  await waitFor(() => expect(item("Plans/brief.md")).toBeTruthy());
  expect(item("Plans/brief.md").querySelector(".excerpt")?.textContent).toBe("Draft the proposal together.");
});

test("reopening a cached document keeps the highlight until its text changes", async () => {
  const registry = new Map<string, unknown>();
  vi.stubGlobal("CSS", { ...globalThis.CSS, highlights: registry });
  vi.stubGlobal("Highlight", class {});
  const path = "Plans/cache.md";
  fill(search(), "this passage");
  await waitFor(() => expect(item(path)).toBeTruthy());
  item(path).click();
  await waitFor(() => expect(registry.has("galley-search")).toBe(true));
  const proof = sessionFor("/workspace/handbook", path);
  await proof.refresh();
  await new Promise((done) => setImmediate(done));
  expect(registry.has("galley-search")).toBe(true);
  edit(path, "# Cache\n\nThe text has changed.");
  await proof.refresh();
  await waitFor(() => expect(registry.has("galley-search")).toBe(false));
});

test("search hides stale paths on failure and recovers on a refresh with the same query", async () => {
  fill(search(), "ledger export");
  await waitFor(() => expect(results().length).toBeGreaterThan(0));
  const searchRequest = vi.spyOn(api, "search").mockRejectedValueOnce(new Error("Offline"));
  refresh();
  await waitFor(() => expect(document.querySelector(".search-results [role=alert]")?.textContent).toContain("Offline"));
  expect(results()).toHaveLength(0);
  refresh();
  await waitFor(() => expect(results().length).toBeGreaterThan(0));
  expect(document.querySelector(".search-results [role=alert]")).toBeNull();
  expect(searchRequest).toHaveBeenCalledTimes(2);
});

test("an old response cannot replace a new query or open a stale match", async () => {
  type Matches = Awaited<ReturnType<typeof api.search>>;
  let respond!: (value: Matches) => void;
  const deferred = new Promise<Matches>((resolve) => { respond = resolve; });
  const request = vi.spyOn(api, "search").mockReturnValueOnce(deferred);
  fill(search(), "late");
  await waitFor(() => expect(request).toHaveBeenCalledWith("late"));
  fill(search(), "Payment retries");
  await waitFor(() => expect(results()).toHaveLength(2));
  respond({ results: [] });
  await new Promise((resolve) => setImmediate(resolve));
  expect(results()).toHaveLength(2);
  press("ArrowDown");
  await waitFor(() => expect(selected()).toBeTruthy());
  fill(search(), "no such result");
  await waitFor(() => expect(results()).toHaveLength(0));
  const before = location.hash;
  press("Enter");
  await waitFor(() => expect(document.querySelector(".library nav")?.textContent).toContain("No results"));
  expect(location.hash).toBe(before);
  expect(selected()).toBeNull();
  button("Clear search").click();
  await waitFor(() => expect(search().value).toBe(""));
  expect(document.activeElement).toBe(search());
});
