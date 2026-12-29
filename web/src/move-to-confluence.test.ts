// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { afterEach, expect, vi } from "vitest";
import { confluence } from "./confluence";
import { scene } from "./mock";
import { button, Events, fill, test, transport, waitFor } from "./testDesk";

const publish = () => button("Add and review");
const preview = () => document.querySelector("dialog output")?.textContent;
const options = () => [...document.querySelectorAll<HTMLButtonElement>('dialog [role="option"]')];
const press = (input: HTMLInputElement, key: string) =>
  input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
async function open() {
  scene("synced");
  Events.stream.onmessage?.({ data: JSON.stringify({ type: "mirror", path: "" }) });
  (await waitFor(() => button("Add to Confluence"))).click();
  await waitFor(publish);
  return document.querySelector<HTMLInputElement>('dialog input[role="combobox"]')!;
}
afterEach(async () => {
  vi.stubGlobal("fetch", transport);
  if (document.querySelector("dialog")) button("Close").click();
  await waitFor(() => expect(document.querySelector("dialog")).toBeNull());
});

test("a move needs a choice and shows the space, ancestor pages, folder and document before review", async () => {
  const input = await open();
  expect(publish().disabled).toBe(true);
  expect(options().map((item) => item.textContent).join(" ")).toContain("Old plans");
  button("Folders").click();
  await waitFor(() => expect(options()).toHaveLength(2));
  expect(options().every((row) => row.textContent?.includes("Folder"))).toBe(true);
  options().find((row) => row.textContent?.includes("Projects 2026"))!.click();
  await waitFor(() => expect(preview()).toContain("Alex Morgan / Overview / Projects 2026 / Webhook delivery"));
  expect(publish().disabled).toBe(false);
  fill(input, "something that does not exist");
  await waitFor(() => expect(options()).toHaveLength(0));
  expect(publish().disabled).toBe(true);
  expect(press(input, "Enter")).toBe(false);
  expect(preview()).not.toContain("Projects 2026");
});

test("a keyboard user can move straight from the Folders filter into the results", async () => {
  const input = await open();
  const folders = button("Folders");
  folders.focus();
  folders.click();
  await waitFor(() => expect(options()).toHaveLength(2));
  expect(document.activeElement).toBe(input);
  press(input, "ArrowDown");
  press(input, "Enter");
  await waitFor(() => expect(publish().disabled).toBe(false));
});

test("keyboard search finds a folder from its ancestors and sends the selected ID with the path", async () => {
  const input = await open();
  const moved = vi.fn();
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (!url.endsWith("mirror/add")) return transport(url, init);
    moved(JSON.parse(String(init?.body)));
    return Response.json({ error: "Choose another folder." }, { status: 409 });
  });
  fill(input, "overview old");
  await waitFor(() => expect(options()).toHaveLength(1));
  expect(press(input, "Enter")).toBe(false);
  await waitFor(() => expect(preview()).toContain("Overview / Old plans"));
  expect(moved).not.toHaveBeenCalled();
  publish().click();
  await waitFor(() => expect(moved).toHaveBeenCalledWith({
    path: "Engineering/webhooks.md", under: "confluence/Overview/Archive", underId: "601",
  }));
  await waitFor(() => expect(document.querySelector("dialog [role=alert]")?.textContent).toContain("Choose another folder."));
  expect(document.querySelector("article h1")?.textContent).toBe("Webhook delivery");
});

test("Add and review shows only the moved document and leaves other pending changes out", async () => {
  await confluence.connect("example.atlassian.net", "reader@example.test", "fixture-only");
  scene("changed");
  Events.stream.onmessage?.({ data: JSON.stringify({ type: "mirror", path: "" }) });
  (await waitFor(() => button("Add to Confluence"))).click();
  await waitFor(publish);
  options().find((item) => item.textContent?.startsWith("Projects 2026"))!.click();
  await waitFor(() => expect(publish().disabled).toBe(false));
  publish().click();
  await waitFor(() => button("Make 1 change"));
  const text = document.querySelector("dialog")?.textContent;
  expect(text).toContain("Webhook delivery");
  expect(text).not.toContain("Reading list");
  expect(text).not.toContain("Refunds");
});
