import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { PageLinks } from "../src/confluence/links.js";

it("a page refresh or a replacement keeps its imported folder and still requires individual approval", async () => {
  const root = join(tmpdir(), "folder-source");
  const links = new PageLinks(root, "sources");
  const path = "plans/a.md";
  const source = { accountId: "one", title: "A", trail: ["Home"], detached: true };
  const folder = { root, id: "90", path: "plans", spaceKey: "HOME", title: "Plans" };
  const url = "https://example.atlassian.net/wiki/pages/101";
  const link = { pageId: "101", spaceId: "1", site: "example.atlassian.net", url, version: 1, hash: "saved" };
  await links.set(path, { ...link, source: { ...source, folder, reviewOnly: true } });
  await links.set(path, { ...link, source: { ...source, title: "Updated" } });
  const seen = (await links.all())[path]!;
  expect(seen.source).toMatchObject({ folder, reviewOnly: true, title: "Updated" });
  const replacement = { from: "101", fromUrl: url, to: "102", temporary: "Copy", version: 1, title: "A" };
  const pending = (await links.swap(path, seen, { ...seen, replacement }))!;
  const next = await links.swap(path, pending, { ...link, pageId: "102", url: url + "2", source, replacement });
  expect(next?.source).toMatchObject({ folder, reviewOnly: true });
});
