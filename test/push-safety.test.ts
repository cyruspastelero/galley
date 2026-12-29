import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type AdfNode, htmlToAdf } from "../src/confluence/adf.js";
import { ConfluenceClient } from "../src/confluence/client.js";
import { Importer } from "../src/confluence/import.js";
import { PageLinks } from "../src/confluence/links.js";
import { moveDoc } from "../src/confluence/move-doc.js";
import { Publisher } from "../src/confluence/publish.js";
import { type PushOptions, Pusher } from "../src/confluence/push.js";
import { relink } from "../src/core/relink.js";
import { DocStore } from "../src/server/store.js";
import { startFakeConfluence } from "./fake-confluence.js";

const SITE = "acme.atlassian.net";
const OPTIONS: PushOptions = { spaceId: null, canDraw: true };
let root: string;
let fake: Awaited<ReturnType<typeof startFakeConfluence>>;
let client: ConfluenceClient;

beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "galley-safety-"));
  fake = await startFakeConfluence();
  client = new ConfluenceClient({ site: SITE, email: "sam@example.com", token: "secret-token" }, fake.url, undefined, ({ hostname }) => hostname === "localhost");
  fake.homes.set("7", "200");
  addPage("200", "Overview", "welcome");
  addPage("201", "Plans", "all plans", "200");
  addPage("202", "Refunds", "refund text", "201");
  addPage("203", "Payouts", "payout text", "201");
  addPage("204", "Old notes", "old text", "200");
});
afterEach(async () => {
  await fake.close();
  await rm(root, { recursive: true });
});

const text = (value: string): AdfNode => ({ type: "text", text: value });
const addPage = (id: string, title: string, body: string, parentId?: string, spaceId = "7"): void =>
  void fake.pages.set(id, { id, title, spaceId, version: 3, body: { type: "doc", version: 1, content: [{ type: "paragraph", content: [text(body)] }] }, ...(parentId ? { parentId } : {}) });
/** Galley opened on a folder, which may be part of a bigger one. */
async function openFolder(folder = ".") {
  await mkdir(join(root, folder), { recursive: true });
  const store = await DocStore.open(join(root, folder));
  const links = new PageLinks(store.root);
  const pusher = new Pusher(client, SITE, store, links, new Publisher(client, await client.me(), SITE, store, links));
  return {
    store,
    links,
    pusher,
    bring: (space = "7") => new Importer(client, SITE, store, links).run(`https://${SITE}/wiki/spaces/${space}`, { folder: "", children: true }),
    plan: async (options = OPTIONS) => (await pusher.plan(options)).steps.map(({ action, title }) => `${action} ${title}`),
    push: async (options = OPTIONS) => pusher.apply((await pusher.plan(options)).approval, options),
  };
}
const put = async (path: string, markdown: string): Promise<void> => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), markdown);
};
const read = (path: string) => readFile(join(root, path), "utf8");
const edit = async (path: string, from: string, to: string): Promise<void> => put(path, (await read(path)).replace(from, to));
const byTitle = (title: string) => [...fake.pages.values()].find((page) => page.title === title);
const bodyOf = (id: string) => JSON.stringify(fake.pages.get(id)?.body);
/** Runs once, just before Confluence handles the first request that matches. */
const before = (method: string, path: RegExp, change: () => void): void => void (fake.hooks.push({ method, path, change }));
const editRemotely = (id: string): void => {
  const page = fake.pages.get(id)!;
  fake.pages.set(id, { ...page, version: page.version + 1, body: { type: "doc", version: 1, content: [{ type: "paragraph", content: [text("a colleague's text")] }] } });
};

describe("somebody works in Confluence during a push", () => {
  it("keeps their edit to a page that is being moved and updated", async () => {
    const { store, links, bring, push, plan } = await openFolder();
    await bring();
    await moveDoc(store, links, "overview/plans/payouts.md", "overview/payouts.md");
    await edit("overview/payouts.md", "payout text", "mine");
    before("PUT", /\/203\/move/, () => editRemotely("203"));
    expect((await push()).failed).toMatchObject({ title: "Payouts", action: "update" });
    expect(bodyOf("203")).toContain("a colleague's text");
    expect(await plan()).toEqual(["blocked Payouts"]);
  });

  it("keeps a page that was edited after the plan was checked", async () => {
    const { bring, push } = await openFolder();
    await bring();
    await edit("overview/plans/refunds.md", "refund text", "mine");
    await rm(join(root, "overview/old-notes.md"));
    before("PUT", /pages\/202$/, () => editRemotely("204"));
    expect((await push()).failed).toMatchObject({ title: "Old notes" });
    expect(fake.pages.has("204")).toBe(true);
  });

  it("keeps a page that just got another page under it", async () => {
    const { bring, push } = await openFolder();
    await bring();
    await edit("overview/plans/refunds.md", "refund text", "mine");
    await rm(join(root, "overview/old-notes.md"));
    before("PUT", /pages\/202$/, () => addPage("300", "Brand new", "x", "204"));
    expect((await push()).failed?.reason).toContain("Brand new");
    expect(fake.pages.has("204")).toBe(true);
  });
});

describe("deleting only what is yours", () => {
  const deletes = () => fake.requests.filter(({ method }) => method === "DELETE");

  it("never deletes a page outside your personal space, even one you wrote", async () => {
    const { bring, push, pusher } = await openFolder();
    for (const [id, page] of fake.pages) fake.pages.set(id, { ...page, spaceId: "99" });
    fake.homes.set("99", "200");
    await bring("99");
    await rm(join(root, "overview/old-notes.md"));
    const { steps } = await pusher.plan(OPTIONS);
    expect(steps).toMatchObject([{ action: "blocked", title: "Old notes" }]);
    expect(steps[0]?.detail).toContain("personal space");
    await push();
    expect(deletes()).toEqual([]);
  });

  it("never deletes a page somebody else wrote in your personal space", async () => {
    const { bring, push, pusher } = await openFolder();
    fake.pages.get("204")!.authorId = "somebody-else";
    await bring();
    await rm(join(root, "overview/old-notes.md"));
    const { steps } = await pusher.plan(OPTIONS);
    expect(steps).toMatchObject([{ action: "blocked", title: "Old notes" }]);
    expect(steps[0]?.detail).toContain("did not create");
    await push();
    expect(deletes()).toEqual([]);
  });

  it("refuses in the delete call itself, whoever asks", async () => {
    addPage("300", "Team page", "x", undefined, "99");
    addPage("301", "Not mine", "x", "200");
    fake.pages.get("301")!.authorId = "somebody-else";
    await expect(client.trashPage({ id: "300", version: 3 }, new Set())).rejects.toThrow("personal space");
    await expect(client.trashPage({ id: "301", version: 3 }, new Set())).rejects.toThrow("did not create");
    expect(deletes()).toEqual([]);
  });

  it.each([
    ["edited", () => editRemotely("204")],
    ["moved to another space", () => void (fake.pages.get("204")!.spaceId = "99")],
  ])("reads the page last, so one that was just %s stays", async (_, change) => {
    before("GET", /pages\/204\/direct-children$/, change);
    await expect(client.trashPage({ id: "204", version: 3 }, new Set())).rejects.toThrow();
    expect(deletes()).toEqual([]);
  });

  it("does not take an empty name for a match, or an answer about another page", async () => {
    fake.pages.get("204")!.authorId = "";
    await expect(client.trashPage({ id: "204", version: 3 }, new Set())).rejects.toThrow("did not create");
    fake.pages.set("204", { ...fake.pages.get("204")!, id: "202", authorId: "me-1" });
    await expect(client.trashPage({ id: "204", version: 3 }, new Set())).rejects.toThrow();
    expect(deletes()).toEqual([]);
  });

  it("notices a page that left your personal space during the push", async () => {
    const { bring, push } = await openFolder();
    await bring();
    await edit("overview/plans/refunds.md", "refund text", "mine");
    await rm(join(root, "overview/old-notes.md"));
    before("PUT", /pages\/202$/, () => void (fake.pages.get("204")!.spaceId = "99"));
    expect((await push()).failed).toMatchObject({ title: "Old notes" });
    expect(deletes()).toEqual([]);
  });
});

describe("the plan is what happens", () => {
  it("moves pages out from under a deleted doc, and puts new docs where the plan says", async () => {
    const { bring, push, plan } = await openFolder();
    await bring();
    await rm(join(root, "overview/plans.md"));
    await put("overview/plans/fees.md", "# Fees\n\ntext\n");
    editRemotely("201");
    expect(await plan()).toEqual(["blocked Plans", "create Fees", "move Payouts", "move Refunds"].sort((a, b) => Number(a.startsWith("blocked")) - Number(b.startsWith("blocked"))));
    expect((await push()).failed).toBeNull();
    for (const title of ["Payouts", "Refunds", "Fees"]) expect(byTitle(title)?.parentId, title).toBe("200");
    expect(await plan()).toEqual(["blocked Plans"]);
  });

  it("never puts a page under a number that belongs to another site", async () => {
    const { store, links, bring, push } = await openFolder();
    await bring();
    await put("overview/other.md", "# Other\n");
    await links.set("overview/other.md", { pageId: "204", spaceId: "7", site: "other.atlassian.net", url: "https://other.atlassian.net/wiki/x", version: 1, hash: "" });
    await moveDoc(store, links, "overview/plans/payouts.md", "overview/other/payouts.md");
    await push();
    expect(fake.pages.get("203")?.parentId).toBe("201");
  });

  it("says where new pages go, and does not take the approval for another space", async () => {
    const { pusher } = await openFolder();
    await put("a.md", "# A\n");
    const { approval, steps } = await pusher.plan({ ...OPTIONS, spaceId: "7" });
    expect(steps[0]?.detail).toBe("the home page of 7");
    await expect(pusher.apply(approval, { ...OPTIONS, spaceId: "99" })).rejects.toMatchObject({ code: "plan-changed" });
  });

  it("uses the chosen space for a doc without a parent page", async () => {
    const { bring, push } = await openFolder();
    await bring();
    await put("loose.md", "# Loose\n");
    await push({ ...OPTIONS, spaceId: "99" });
    expect(byTitle("Loose")?.spaceId).toBe("99");
  });

  it("names a link the page will not have, and adds it once the other doc is a page", async () => {
    const { bring, pusher, push, plan } = await openFolder();
    await bring();
    await put("overview/b.md", "# B\n\n```mermaid\nflowchart TD\n  A --> B\n```\n");
    await edit("overview/plans/refunds.md", "refund text", "see [B](../b.md)");
    const terminal = { ...OPTIONS, canDraw: false };
    const { steps } = await pusher.plan(terminal);
    expect(steps.find(({ action }) => action === "update")?.notes).toHaveLength(1);
    await push(terminal);
    expect(await plan(terminal)).toEqual(["blocked B"]);
    await put("overview/b.md", "# B\n\ntext\n");
    await push();
    await push();
    expect(bodyOf("202")).toContain(`/pages/${byTitle("B")?.id}`);
    expect(await plan()).toEqual([]);
  });

  it("sends nothing when a diagram could not be drawn, so the one on the page stays", async () => {
    const { bring, push } = await openFolder();
    await bring();
    await edit("overview/old-notes.md", "old text", "```mermaid\nflowchart TD\n  A --> B\n```");
    await edit("overview/plans/refunds.md", "refund text", "mine");
    const { done, failed } = await push();
    expect(done).toEqual([]);
    expect(failed).toMatchObject({ title: "Old notes" });
    expect(bodyOf("202")).toContain("refund text");
  });

  it("does not link to a page it deletes", async () => {
    const { bring, push } = await openFolder();
    await bring();
    await rm(join(root, "overview/old-notes.md"));
    await put("overview/new.md", "# New\n\nsee [old](old-notes.md)\n");
    const { done } = await push();
    expect(JSON.stringify(byTitle("New")?.body)).not.toContain("/pages/204");
    expect(done.find(({ title }) => title === "New")?.notes).toHaveLength(1);
  });

  it("puts nothing under a page the plan did not name when the space has no home page", async () => {
    const { bring, push, plan } = await openFolder();
    await bring();
    fake.homes.delete("7");
    await rm(join(root, "overview.md"));
    editRemotely("200");
    await put("overview/new.md", "# New\n");
    expect((await plan()).filter((step) => step.startsWith("move"))).toEqual([]);
    expect((await push()).failed).toBeNull();
    expect(byTitle("New")?.parentId).toBeUndefined();
  });

  it("names a picture Confluence cannot show", async () => {
    const { bring, pusher } = await openFolder();
    await bring();
    await put("overview/c.md", "# C\n\n![Chart](c.bmp)\n");
    await put("overview/c.bmp", "BM");
    const { steps } = await pusher.plan({ ...OPTIONS, canDraw: false });
    expect(steps[0]?.notes.join()).toContain("Chart");
  });
});

describe("a folder that is part of a bigger one", () => {
  it("has nothing to push when nothing changed", async () => {
    await (await openFolder()).bring();
    expect(await (await openFolder("overview/plans")).plan()).toEqual([]);
  });

  it("puts a new doc under the page of the folder it is in", async () => {
    await (await openFolder()).bring();
    await put("overview/plans/fees.md", "# Fees\n");
    expect((await (await openFolder("overview/plans")).push()).failed).toBeNull();
    expect(byTitle("Fees")?.parentId).toBe("201");
    expect(await (await openFolder()).plan()).toEqual([]);
  });

  it("still notices a doc that was moved out of a page in the open folder", async () => {
    const top = await openFolder();
    await top.bring();
    await moveDoc(top.store, top.links, "overview/plans/refunds.md", "overview/refunds.md");
    const inner = await openFolder("overview");
    expect(await inner.plan()).toEqual(["move Refunds"]);
    await inner.push();
    expect(fake.pages.get("202")?.parentId).toBe("200");
    expect(await top.plan()).toEqual([]);
  });

  it("still notices a move inside a folder that was imported by itself", async () => {
    const team = await openFolder("team");
    const importer = new Importer(client, SITE, team.store, team.links);
    for (const id of ["201", "204"]) await importer.run(`https://${SITE}/wiki/spaces/7/pages/${id}`, { folder: "", children: false });
    const top = await openFolder();
    await moveDoc(top.store, top.links, "team/old-notes.md", "team/plans/old-notes.md");
    expect(await top.plan()).toEqual(["move Old notes"]);
  });

  it("leaves its docs where they are when the page above it was deleted in Confluence", async () => {
    await (await openFolder()).bring();
    fake.pages.delete("201");
    for (const id of ["202", "203"]) fake.pages.get(id)!.parentId = "200";
    expect(await (await openFolder("overview/plans")).plan()).toEqual([]);
  });

  it("does not move a space under a doc that happens to be above it", async () => {
    await put("team.md", "# Team\n");
    await (await openFolder("team")).bring();
    addPage("301", "Beside home", "x");
    await (await openFolder("team")).bring();
    expect(await (await openFolder()).plan()).toEqual(["create Team"]);
  });
});

describe("moving a doc", () => {
  it("into its own folder takes everything along", async () => {
    const { store, links } = await openFolder();
    await put("a.md", "# A\n\n[x](a/x.md)\n");
    await put("a/x.md", "# X\n");
    await put("a/z/x.md", "# ZX\n");
    await moveDoc(store, links, "a.md", "a/z.md");
    expect(await read("a/z.md")).toContain("(z/x.md)");
    expect(await read("a/z/x.md")).toContain("# X");
    expect(await read("a/z/z/x.md")).toContain("# ZX");
  });

  it("changes nothing when any name is taken, whatever its letter case", async () => {
    const { store, links } = await openFolder();
    await put("m.md", "# M\n");
    await put("m/a.md", "# MA\n");
    await put("m/x.md", "# MX\n");
    await put("n/X.md", "# NX\n");
    await expect(moveDoc(store, links, "m.md", "n.md")).rejects.toMatchObject({ code: "exists" });
    expect((await store.list()).map(({ path }) => path).sort()).toEqual(["m.md", "m/a.md", "m/x.md", "n/X.md"]);
  });

  it("does not split a doc from the docs under it when only the letter case changes", async () => {
    const { store, links } = await openFolder();
    await put("m.md", "# M\n");
    await put("m/a.md", "# MA\n");
    await expect(moveDoc(store, links, "m.md", "M.md")).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("addresses after a move", () => {
  const move = (markdown: string, from: string, to: string) => relink(markdown, "t.md", "t.md", new Map([[from, to]]));
  it.each([
    ["an entity", "[b&c.md](b&amp;c.md)", "b&c.md", "z/b.md", "[b&c.md](z/b.md)"],
    ["the address in the title", '[t](a.md "see \\"a.md\\"")', "a.md", "z/a.md", '[t](z/a.md "see \\"a.md\\"")'],
    ["an escape", "[t](a\\_b.md)", "a_b.md", "z/c.md", "[t](z/c.md)"],
    ["a bracket in the new name", "[t](p.md)", "p.md", "z/p).md", "[t](z/p%29.md)"],
    ["a picture in a link", "[![a](p.png)](p.md)", "p.md", "q.md", "[![a](p.png)](q.md)"],
    ["a definition", '[a.md]: a.md "a.md"', "a.md", "b.md", '[a.md]: b.md "a.md"'],
  ])("handles %s", (_, markdown, from, to, expected) => expect(move(markdown, from, to)).toBe(expected));
});
