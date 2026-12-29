import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { planDoc } from "../src/cli/where.js";
import { PageLinks } from "../src/confluence/links.js";
import { type MirrorRecord, Mirrors } from "../src/confluence/mirrors.js";

let root: string;
beforeEach(async () => void (root = await realpath(await mkdtemp(join(tmpdir(), "galley-where-")))));
afterEach(() => rm(root, { recursive: true }));

async function doc(path: string, title: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), `# ${title}\n`);
}

function mirror(overrides: Partial<MirrorRecord> = {}) {
  return new Mirrors().change(root, () => ({
    folder: "confluence-2", site: "acme.atlassian.net", accountId: "sam", spaceId: "7", spaceKey: "~sam", spaceName: "Sam", homeId: null,
    isSynced: true, isReady: true, lastSyncedAt: "2026-01-01T00:00:00Z", error: null, errorCode: null, nodes: [], conflicts: [], running: null,
    ...overrides,
  }));
}

it("finds an exact title anywhere before considering a filename or creating a duplicate", async () => {
  await doc("plans.md", "Plans");
  await doc("elsewhere/old-name.md", "Plans: June");
  expect(await planDoc(" plans:   JUNE  ", root, false)).toMatchObject({ action: "edit", path: "elsewhere/old-name.md", parent: null });
  await doc("plans/june.md", "Plans: June");
  expect(await planDoc("Plans: June", root, false)).toMatchObject({ action: "choose", path: null, choices: ["elsewhere/old-name.md", "plans/june.md"] });
});

it("uses the most specific page, including index pages and URL-encoded relative links", async () => {
  await doc("plans.md", "Plans");
  await doc("plans/First Quarter/index.md", "Plans: First Quarter");
  expect(await planDoc("Plans: First Quarter — Refunds", root, false)).toMatchObject({
    action: "create", path: "plans/First Quarter/refunds.md", parent: "plans/First Quarter/index.md", linkFromParent: "refunds.md", linkToParent: "index.md",
  });
  await doc("Getting started.md", "Getting started");
  expect(await planDoc("Getting started: Setup", root, false)).toMatchObject({
    action: "create", path: "Getting started/setup.md", linkToParent: "../Getting%20started.md", linkFromParent: "Getting%20started/setup.md",
  });
});

it("follows an existing folder and uses the root for a new topic, without creating files or history", async () => {
  await doc("runbooks/cache.md", "Cache");
  expect(await planDoc("Runbooks: Login", root, false)).toMatchObject({ action: "create", path: "runbooks/login.md", parent: null });
  expect(await planDoc("New topic", root, false)).toMatchObject({ action: "create", root, path: "new-topic.md", parent: null });
  expect(await readdir(root)).toEqual(["runbooks"]);
  expect(await readdir(join(root, "runbooks"))).toEqual(["cache.md"]);
});

it("can use an empty topic folder and leaves neighboring folders alone", async () => {
  await mkdir(join(root, "decisions"));
  expect(await planDoc("Decisions: Cache", root, false)).toMatchObject({ action: "create", path: "decisions/cache.md" });
  expect(await readdir(join(root, "decisions"))).toEqual([]);
});

it("offers choices for competing parents and occupied names, without suggesting an edit to another topic", async () => {
  await doc("east/plans.md", "Plans");
  await doc("west/plans.md", "Plans");
  expect(await planDoc("Plans: July", root, false)).toMatchObject({ action: "choose", path: null, choices: ["east/plans.md", "west/plans.md"] });
  await doc("targets.md", "An unrelated topic");
  expect(await planDoc("Targets", root, false)).toMatchObject({ action: "choose", path: null, choices: ["targets.md"] });
  expect(await readFile(join(root, "targets.md"), "utf8")).toBe("# An unrelated topic\n");
});

it("refuses unsafe names, agent rules, symbolic links and paths leading out of the docs root", async () => {
  for (const title of ["", "../escape", "one\ntwo", "AGENTS", "CLAUDE", "Gemini"]) await expect(planDoc(title, root, false)).rejects.toThrow();
  await doc("plans.md", "Plans");
  await symlink("..", join(root, "plans"));
  await expect(planDoc("Plans: June", root, false)).rejects.toThrow();
  await doc("page.md", "Page");
  await symlink("page.md", join(root, "other.md"));
  await expect(planDoc("Other", root, false)).rejects.toThrow();
});

it("keeps personal docs out of default results and uses only the configured, ready mirror on request", async () => {
  await doc("confluence-2/overview/plans.md", "Plans");
  await expect(planDoc("Plans", root, true)).rejects.toThrow();
  await mirror();
  expect(await planDoc("Plans", root, false)).toMatchObject({ action: "create", path: "plans.md" });
  await symlink("confluence-2/overview/plans.md", join(root, "shortcut.md"));
  expect(await planDoc("Plans", root, false)).toMatchObject({ action: "create", path: "plans.md" });
  expect(await planDoc("Plans", root, true)).toMatchObject({ action: "edit", root, path: "confluence-2/overview/plans.md" });
  expect(await planDoc("Plans: June", root, true)).toMatchObject({ action: "create", root, path: "confluence-2/overview/plans/june.md" });
  const folder = join(root, "confluence-2/overview");
  await expect(planDoc("Plans", folder, false)).rejects.toThrow();
  expect(await planDoc("Plans", folder, true)).toMatchObject({ action: "edit", root: folder, path: "plans.md" });
  await mirror({ isSynced: false });
  await expect(planDoc("Plans", root, true)).rejects.toThrow();
  await mirror({ isReady: false });
  await expect(planDoc("Plans", root, true)).rejects.toThrow();
});

it("does not place a new doc inside a personal mirror through a local parent of the same name", async () => {
  await mirror();
  await doc("confluence-2.md", "Reports");
  await doc("confluence-2/old.md", "Reports: Old");
  await expect(planDoc("Reports: June", root, false)).rejects.toThrow();
});

it("leaves a missing file's page link alone instead of suggesting an unrelated replacement", async () => {
  const page = { site: "acme.atlassian.net", pageId: "5", spaceId: "7", url: "https://acme.atlassian.net/wiki/5", hash: "", version: 1 };
  await new PageLinks(root).set("lost.md", page);
  await expect(planDoc("Lost", root, false)).rejects.toThrow(/page/i);
  expect((await new PageLinks(root).all())["lost.md"]).toMatchObject(page);
});

it("keeps a pending deletion reserved when an agent starts from a nested personal folder", async () => {
  const folder = join(root, "confluence-2/overview");
  await mkdir(folder, { recursive: true });
  await mirror({ nodes: [{ kind: "page", title: "Retired plan", id: "5", parentId: "", version: 1 }] });
  const links = new PageLinks(join(root, "confluence-2"));
  const page = { site: "acme.atlassian.net", pageId: "5", spaceId: "7", url: "https://acme.atlassian.net/wiki/5", hash: "", version: 1 };
  await links.set(".galley/trash/123/overview/lost.md", page);
  await expect(planDoc("Lost", folder, true)).rejects.toThrow(/still belongs to a Confluence page/);
  expect(await planDoc("New plan", folder, true)).toMatchObject({ action: "create", root: folder, path: "new-plan.md" });
  expect(await readdir(folder)).toEqual([]);
});

it("refuses a file in place of the folder for a page's children", async () => {
  await doc("payments.md", "Payments");
  await writeFile(join(root, "payments"), "already a file");
  await expect(planDoc("Payments: Refund plan", root, false)).rejects.toThrow();
});

it("stops on a title that already belongs to a page outside a selected personal folder", async () => {
  await doc("confluence-2/overview/index.md", "Overview");
  await mirror({ nodes: [{ kind: "page", title: "Refunds", id: "8", parentId: "", version: 1 }] });
  await expect(planDoc("Refunds", join(root, "confluence-2/overview"), true)).rejects.toThrow(/already has a page/);
});
