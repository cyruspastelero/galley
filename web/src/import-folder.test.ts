// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { afterEach, beforeEach, expect, vi } from "vitest";
import { confluence } from "./confluence";
import { scene } from "./mock";
import { link } from "./model";
import { button, Events, fill, test, transport, waitFor } from "./testDesk";

const site = "example.atlassian.net";
const address = "https://" + site + "/wiki/spaces/ENG/folder/808";
const folder = { id: "808", title: "Engineering", path: "Engineering", key: "saved-folder", url: address, site };
const path = "Engineering/webhooks.md";
const page = { title: "Webhook delivery", path, reason: "", lost: [], result: "unchanged" };
const source = { site, url: "https://" + site + "/wiki/pages/901", spaceId: "88", pageId: "901", title: page.title,
  version: 4, key: "verified-source", trail: ["Team", "Engineering"], isCurrent: false, isReplacing: false };
const writes: { route: string; body: unknown }[] = [];
let imported = false;
let reviewed = "";
let mismatch = false;
const text = () => document.querySelector("dialog")?.textContent ?? "";
const emit = (event: object) => Events.stream.onmessage?.({ data: JSON.stringify({ path: "", ...event }) });

beforeEach(async () => {
  vi.stubGlobal("fetch", transport);
  await confluence.connect(site, "reader@example.test", "mock-only-value");
  scene("synced");
  emit({ type: "mirror" });
  imported = mismatch = false;
  reviewed = "";
  writes.length = 0;
  location.hash = link("README.md");
  await waitFor(() => expect(document.querySelector("article h1")?.textContent).toBe("Team handbook"));
  await waitFor(() => button("Add to Confluence"));
  vi.stubGlobal("fetch", async (request: string, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(request, location.href);
    const route = pathname.slice("/__mock/".length);
    if (init?.method === "POST") writes.push({ route, body: JSON.parse(String(init.body)) });
    if (route === "confluence/imported-folders") return Response.json({ folders: imported ? [folder] : [] });
    if (route === "confluence/import") {
      imported = true;
      return Response.json({ folder, pages: [{ ...page, result: "created" }] });
    }
    if (route === "confluence/imported-folders/sync") {
      return Response.json({ folder: mismatch ? { ...folder, key: "another" } : folder, pages: [
        { ...page, reviewPageId: "901" },
        { ...page, title: "No access", result: "skipped", reason: "Your copy was kept.", path: "Engineering/api.md" },
        { ...page, title: "Other page", path: "Engineering/rate-limits.md" },
      ] });
    }
    if (route === "confluence/page" && imported && searchParams.get("path") === path) {
      return Response.json({ page: null, suggestedParent: null, source });
    }
    if (route === "confluence/compare") {
      reviewed = searchParams.get("sourceKey") ?? "";
      return Response.json({ before: "Old wording", after: "My edits", beforeTitle: page.title, afterTitle: page.title,
        url: source.url, version: 5, notes: [], approval: "review" });
    }
    return transport(request, init);
  });
});
afterEach(async () => {
  document.querySelector<HTMLButtonElement>('dialog [aria-label="Close"]')?.click();
  document.querySelector<HTMLButtonElement>('[aria-label="Close publish panel"]')?.click();
  await waitFor(() => expect(document.querySelector("dialog,.kit.publish")).toBeNull());
  vi.stubGlobal("fetch", transport);
});

async function openFolder() {
  button("Import from Confluence").click();
  const input = await waitFor(() => {
    const field = document.querySelector<HTMLInputElement>('dialog input[name="page"]');
    if (!field) throw new Error("No URL field");
    return field;
  });
  expect(text()).toMatch(/folder/i);
  fill(input, address);
  button("Import").click();
  await waitFor(() => expect(text()).toContain("Open folder"));
  button("Open folder").click();
  await waitFor(() => expect(location.hash).toBe(link("Engineering/")));
  await waitFor(() => button("Sync folder"));
}

test("a folder import opens the local folder and can sync its verified source without retyping a URL", async () => {
  await openFolder();
  expect(writes).toEqual([{ route: "confluence/import", body: { page: address } }]);
  button("Sync folder").click();
  await waitFor(() => expect(text()).toContain("Engineering"));
  expect(document.querySelector<HTMLAnchorElement>("dialog a")?.href).toBe(address);
  button("Check for changes").click();
  await waitFor(() => expect(text()).toContain("Your copy was kept."));
  expect(text()).toContain("1 unchanged");
  expect(document.querySelectorAll("dialog [aria-label^='Review changes for ']")).toHaveLength(1);
  button("Review changes for Webhook delivery").click();
  await waitFor(() => expect(text()).toContain("Update original"));
  expect(reviewed).toBe(source.key);
  expect(location.hash).toBe(link(path));
  expect(writes).toEqual([
    { route: "confluence/import", body: { page: address } },
    { route: "confluence/imported-folders/sync", body: { path: folder.path, key: folder.key } },
  ]);
});

test("sync is reachable from a page in the imported folder and a different folder response is refused", async () => {
  await openFolder();
  location.hash = link(path);
  await waitFor(() => button("Update original"));
  button("Replace original…");
  button("Add as new page").click();
  await waitFor(() => expect(text()).toContain("removes its link to the original"));
  button("Cancel").click();
  await waitFor(() => expect(document.querySelector("dialog")).toBeNull());
  mismatch = true;
  button("Sync folder").click();
  (await waitFor(() => button("Check for changes"))).click();
  await waitFor(() => expect(text()).toContain("Unexpected server response"));
  expect(text()).not.toContain("Review changes");
  expect(writes).toHaveLength(2);
});

test("a folder result cannot direct the user to review a document outside the folder", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ folder, pages: [{ ...page, path: "Engineering/../other.md", reviewPageId: "901" }] }));
  await expect(confluence.import(address)).rejects.toThrow("Unexpected server response");
});
