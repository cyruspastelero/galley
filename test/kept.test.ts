import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type AdfNode, htmlToAdf } from "../src/confluence/adf.js";
import { ConfluenceClient } from "../src/confluence/client.js";
import { configFolder } from "../src/confluence/config-folder.js";
import { Importer } from "../src/confluence/import.js";
import { PageLinks } from "../src/confluence/links.js";
import { moveDoc } from "../src/confluence/move-doc.js";
import { type PublishError, Publisher } from "../src/confluence/publish.js";
import { Pusher } from "../src/confluence/push.js";
import { DocStore } from "../src/server/store.js";
import { startFakeConfluence } from "./fake-confluence.js";

const require = createRequire(import.meta.url);
const Ajv = (require("ajv-draft-04") as { default: new (options: object) => { compile(schema: unknown): ((data: unknown) => boolean) & { errors?: unknown } } }).default;
const isValidAdf = new Ajv({ strict: false }).compile(require("@atlaskit/adf-schema/dist/json-schema/v1/full.json"));

const SITE = "acme.atlassian.net";
const FILE = "page.md";
const memory = join(configFolder(), "originals");
let root: string;
let fake: Awaited<ReturnType<typeof startFakeConfluence>>;
let store: DocStore;
let links: PageLinks;
let importer: Importer;
let publisher: Publisher;
let pusher: Pusher;

beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "galley-kept-"));
  fake = await startFakeConfluence();
  const client = new ConfluenceClient({ site: SITE, email: "sam@example.com", token: "secret-token" }, fake.url, undefined, ({ hostname }) => hostname === "localhost");
  store = await DocStore.open(root);
  links = new PageLinks(store.root);
  importer = new Importer(client, SITE, store, links);
  publisher = new Publisher(client, await client.me(), SITE, store, links);
  pusher = new Pusher(client, SITE, store, links, publisher);
});
afterEach(async () => {
  await fake.close();
  await rm(root, { recursive: true });
});

const text = (value: string, ...marks: NonNullable<AdfNode["marks"]>): AdfNode => ({ type: "text", text: value, ...(marks.length ? { marks } : {}) });
const p = (...content: (AdfNode | string)[]): AdfNode => ({ type: "paragraph", content: content.map((item) => (typeof item === "string" ? text(item) : item)) });
const coloured = (value: string, color = "#ff0000"): AdfNode => p(text(value, { type: "textColor", attrs: { color } }));
const macro = (key: string, id: string): AdfNode => ({ type: "extension", attrs: { extensionKey: key, extensionType: "com.atlassian.confluence.macro.core", localId: id, layout: "default", parameters: { macroParams: { q: { value: id } } } } });
const panel: AdfNode = { type: "panel", attrs: { panelType: "custom", panelColor: "#abcdef", panelIcon: ":rocket:", localId: "p1" }, content: [p("Launch on Monday")] };
const picture = (id: string): AdfNode => ({ type: "mediaSingle", attrs: { layout: "wrap-left", width: 33 }, content: [{ type: "media", attrs: { type: "file", id, collection: "contentId-200", width: 10, height: 10 } }] });
const link = (value: string, id: string): AdfNode => text(value, { type: "link", attrs: { href: `https://${SITE}/wiki/spaces/ENG/pages/${id}/X` } });

const addPage = (id: string, title: string, content: AdfNode[], parentId?: string): void =>
  void fake.pages.set(id, { id, title, spaceId: "7", version: 3, body: { type: "doc", version: 1, content }, ...(parentId ? { parentId } : {}) });
const bring = async (...content: AdfNode[]) => {
  addPage("200", "Page", content);
  return (await importer.run("200", { folder: "", children: true }))[0]!;
};
const publish = (overwrite: string | null = null, path = FILE) =>
  publisher.publish({ path, spaceId: null, parentId: null, pageId: null, pictures: new Map(), overwrite, baseHash: null });
const refusal = (path = FILE): Promise<PublishError> => publish(null, path).then(() => Promise.reject(new Error("It did not ask.")), (error: unknown) => error as PublishError);
const read = (path = FILE) => readFile(join(root, path), "utf8");
const write = (markdown: string, path = FILE) => writeFile(join(root, path), markdown);
const edit = async (from: string, to: string, path = FILE) => {
  const before = await read(path);
  expect(before).toContain(from);
  await write(before.replace(from, to), path);
};
const onPage = (id = "200") => fake.pages.get(id)!.body.content;
const uploads = () => fake.requests.filter(({ method, path }) => method === "PUT" && path.endsWith("/child/attachment"));

describe("editing one part of an imported page", () => {
  it("keeps every other part exactly as Confluence had it", async () => {
    fake.attachments.set("200", ["a.png"]);
    const comment = p(text("Agreed", { type: "annotation", attrs: { id: "c1", annotationType: "inlineComment" } }), { type: "mention", attrs: { id: "u1", text: "@Mara", accessLevel: "" } });
    const table: AdfNode = { type: "table", attrs: { layout: "wide", localId: "t" }, content: [{ type: "tableRow", content: [{ type: "tableCell", attrs: { colwidth: [77] }, content: [p("no header")] }] }] };
    const columns: AdfNode = { type: "layoutSection", content: [70, 30].map((width) => ({ type: "layoutColumn", attrs: { width }, content: [p(`w${width}`)] })) };
    const embed: AdfNode = { type: "embedCard", attrs: { url: "https://example.com/board", layout: "center" } };
    const rest = [panel, p(), coloured("red"), macro("jira", "m1"), comment, table, columns, embed, picture("file-a.png")];
    const item = await bring(p("Intro"), ...rest);
    expect(item.lost).toEqual(expect.arrayContaining(["custom panels", "text colours", "jira macro", "an embedded page"]));
    await edit("Intro", "New intro");
    await publish();
    expect(onPage()).toEqual([p("New intro"), ...rest]);
    expect(uploads()).toEqual([]);
    expect(isValidAdf({ type: "doc", version: 1, content: onPage() }), JSON.stringify(isValidAdf.errors)).toBe(true);
  });

  it("does it again after a publish, and again after that", async () => {
    const rest = [panel, macro("jira", "m1")];
    await bring(p("one"), ...rest);
    for (const [from, to] of [["one", "two"], ["two", "three"], ["three", "four"]] as const) {
      await edit(from, to);
      await publish();
      expect(onPage()).toEqual([p(to), ...rest]);
    }
    expect((await links.all())[FILE]?.lost).toEqual(["custom panels", "jira macro"]);
    await edit("Launch on Monday", "Launch on Friday");
    expect(await refusal()).toMatchObject({ code: "would-lose-content", message: expect.stringMatching(/Launch on Monday.*custom panels/) as string });
  });

  it("follows blocks that swap places", async () => {
    await bring(coloured("first"), panel, macro("jira", "a"), macro("jira", "b"));
    const [title, a, b, c, d] = (await read()).trim().split("\n\n");
    await write([title, d, b, a, c].join("\n\n"));
    await publish();
    expect(onPage()).toEqual([macro("jira", "b"), panel, coloured("first"), macro("jira", "a")]);
  });

  it("does not take lining up a table for an edit", async () => {
    const table: AdfNode = { type: "table", attrs: { localId: "t" }, content: ["tableHeader", "tableCell"].map((type) => ({ type: "tableRow", content: [{ type, attrs: { colwidth: [77], background: "#eeeeee" }, content: [p("x")] }] })) };
    await bring(table, p("a"));
    await edit("| x |\n|---|\n| x |", "| x   |\n| --- |\n| x   |");
    await publish();
    expect(onPage()).toEqual([table, p("a")]);
  });

  it("names the block and what it would lose when a coloured one is edited", async () => {
    await bring(p("Intro"), coloured("Careful now, this is hot"));
    await edit("hot", "very hot");
    const error = await refusal();
    expect(error).toMatchObject({ code: "would-lose-content" });
    expect(error.message).toContain("Careful now, this is hot");
    expect(error.message).toContain("text colours");
    expect(fake.pages.get("200")?.version).toBe(3);
    await publish(error.approval);
    expect(onPage()).toEqual([p("Intro"), p("Careful now, this is very hot")]);
    await edit("very hot", "cold");
    await expect(publish()).resolves.toMatchObject({ created: false });
  });

  it("notices a coloured block that was edited and moved at the same time", async () => {
    await bring(coloured("the quick brown fox jumps"), p("middle"), p("end"));
    await write("# Page\n\nmiddle\n\nend\n\nthe quick brown fox leaps\n");
    expect((await refusal()).message).toContain("text colours");
  });

  it("asks again when more would be lost than the reader agreed to", async () => {
    await bring(coloured("one thing"), p("x"), panel);
    await edit("one thing", "another thing");
    const { approval } = await refusal();
    await edit("Launch", "Start");
    await expect(publish(approval)).rejects.toMatchObject({ code: "would-lose-content" });
  });

  it("sends the title back as it was when Markdown could not hold it", async () => {
    addPage("200", "A  B", [p("x")]);
    await importer.run("200", { folder: "", children: true });
    const [path] = Object.keys(await links.all());
    await edit("x", "y", path);
    await publish(null, path);
    expect(fake.pages.get("200")).toMatchObject({ title: "A  B", version: 4 });
  });
});

describe("blocks that look the same here", () => {
  it.each([[0, "b"], [1, "a"]])("keeps the right one when macro %i of two identical ones is deleted", async (gone, left) => {
    await bring(macro("jira", "a"), macro("jira", "b"), p("x"));
    const blocks = (await read()).trim().split("\n\n");
    blocks.splice(1 + gone, 1);
    await write(blocks.join("\n\n"));
    await publish();
    expect(onPage()).toEqual([macro("jira", left), p("x")]);
  });

  it("uses the blocks around them to tell which one is left", async () => {
    await bring(p("a"), coloured("same", "#ff0000"), p("b"), coloured("same", "#00ff00"), p("c"));
    await edit("same\n\n", "");
    await publish();
    expect(onPage()).toEqual([p("a"), p("b"), coloured("same", "#00ff00"), p("c")]);
  });

  it("asks instead of guessing when nothing tells them apart", async () => {
    await bring(coloured("same", "#ff0000"), coloured("same", "#00ff00"));
    await edit("same\n\n", "");
    expect(await refusal()).toMatchObject({ code: "would-lose-content", message: expect.stringMatching(/same.*cannot tell/) as string });
  });

  it("does not ask when it makes no difference", async () => {
    await bring(p("same"), p("same"), panel);
    await edit("same\n\n", "");
    await publish();
    expect(onPage()).toEqual([p("same"), panel]);
  });

  it("gives a copied macro an id of its own", async () => {
    await bring(macro("jira", "a"), p("x"));
    await write(`${await read()}\n{kept:jira macro}\n`);
    await publish();
    expect(onPage()).toHaveLength(3);
    expect(onPage()[0]).toEqual(macro("jira", "a"));
    expect(onPage()[2]?.attrs).toMatchObject({ extensionKey: "jira", parameters: { macroParams: { q: { value: "a" } } } });
    expect(onPage()[2]?.attrs?.["localId"]).not.toBe("a");
  });

  it("keeps a macro and the text in it together", async () => {
    const box: AdfNode = { ...macro("excerpt", "e"), type: "bodiedExtension", content: [p("inside"), p("more")] };
    await bring(p("inside"), box, p("end"));
    await edit("end", "the end");
    await publish();
    expect(onPage()).toEqual([p("inside"), box, p("the end")]);
    await edit("more", "less");
    expect((await refusal()).message).toContain("excerpt macro");
  });
});

describe("links and pictures", () => {
  it("keeps the originals of a doc that was moved", async () => {
    fake.attachments.set("200", ["a.png"]);
    const content = [p(text("red ", { type: "textColor", attrs: { color: "#ff0000" } }), link("other", "201")), picture("file-a.png"), panel];
    addPage("201", "Other", [p("x")], "200");
    await bring(...content, p("last"));
    await moveDoc(store, links, "page/other.md", "elsewhere/deep/other.md");
    await moveDoc(store, links, FILE, "archive/2026/page.md");
    await edit("last", "final", "archive/2026/page.md");
    await publish(null, "archive/2026/page.md");
    expect(onPage()).toEqual([...content, p("final")]);
    expect(uploads()).toEqual([]);
  });

  it("sends a picture again when its file was replaced", async () => {
    fake.attachments.set("200", ["a.png"]);
    await bring(picture("file-a.png"));
    const file = (await readdir(join(root, "assets")))[0]!;
    await writeFile(join(root, "assets", file), "other bytes");
    await publish();
    expect(uploads()).toHaveLength(1);
  });

  it("does not send an unchanged picture twice", async () => {
    await writeFile(join(root, "a.png"), "bytes");
    await write("# Mine\n\n![A](a.png)\n\ntext\n");
    const send = () => publisher.publish({ path: FILE, spaceId: "7", parentId: null, pageId: null, pictures: new Map(), overwrite: null, baseHash: null });
    await send();
    await edit("text", "words");
    await send();
    expect(uploads()).toHaveLength(1);
    expect(onPage("100").map(({ type }) => type)).toEqual(["mediaSingle", "paragraph"]);
  });

  it("tries a picture again that did not arrive the last time", async () => {
    await writeFile(join(root, "a.png"), "bytes");
    await bring(p("x"));
    await write("# Page\n\n![A](a.png)\n");
    const list = fake.attachments.get.bind(fake.attachments);
    fake.hooks.push({ method: "GET", path: /attachments$/, change: () => void fake.attachments.delete("200") });
    await expect(publish()).rejects.toThrow("did not list");
    expect(onPage()).toEqual([p("x")]);
    await publish();
    expect(list("200")).toHaveLength(1);
    expect(onPage()[0]?.type).toBe("mediaSingle");
  });

  it("fills in a link once the doc it leads to is a page", async () => {
    await write("# Later\n\ntext\n", "later.md");
    await bring(p("x"), panel);
    await edit("x", "[later](later.md)");
    await publish();
    expect(JSON.stringify(onPage())).not.toContain("href");
    await publisher.publish({ path: "later.md", spaceId: "7", parentId: null, pageId: null, pictures: new Map(), overwrite: null, baseHash: null });
    await publish();
    expect(JSON.stringify(onPage()[0])).toContain("href");
    expect(onPage()[1]).toEqual(panel);
  });
});

describe("what Galley remembers", () => {
  const files = () => readdir(memory).catch(() => [] as string[]);

  it.each([
    ["missing", (file: string) => rm(file)],
    ["damaged", (file: string) => writeFile(file, "{")],
    ["changed by something else", async (file: string) => writeFile(file, (await readFile(file, "utf8")).replace("jira", "html"))],
  ])("asks before publishing when it is %s", async (_name, spoil) => {
    await bring(p("x"), macro("jira", "a"));
    const [id] = [(await links.all())[FILE]?.originals];
    await spoil(join(memory, `${id}.json`));
    await edit("x", "y");
    expect(await refusal()).toMatchObject({ code: "would-lose-content", message: expect.stringContaining("jira macro") as string });
    const { steps } = await pusher.plan({ spaceId: null, canDraw: true });
    expect(steps).toMatchObject([{ action: "blocked" }]);
  });

  it("is outside the docs, private, and gone with the page link", async () => {
    const before = await files();
    await bring(p("x"), panel);
    await edit("x", "y");
    await publish();
    expect((await files()).filter((name) => !before.includes(name))).toHaveLength(1);
    const inDocs = (await readdir(root, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => relative(root, join(entry.parentPath, entry.name)));
    // The versions of the doc itself are there, and nothing else.
    const isHistory = (name: string): boolean => /^\.galley\/history\/(\.gitignore|tidied|texts\/[0-9a-f]{64}\.md|docs\/[0-9a-f]{32}\/[0-9a-z]{13}\.json)$/.test(name);
    expect(inDocs.filter((name) => !isHistory(name))).toEqual([FILE]);
    await links.remove(FILE);
    expect((await files()).filter((name) => !before.includes(name))).toEqual([]);
  });

  it("survives many docs being saved at the same time by two Galleys", async () => {
    await bring(p("x"), panel);
    const link = (await links.all())[FILE]!;
    const originals = (await links.originals(link))!;
    await Promise.all(Array.from({ length: 8 }, (_, index) => new PageLinks(store.root).set(`${index}.md`, link, { ...originals, targets: { a: String(index) } })));
    const all = await links.all();
    for (let index = 0; index < 8; index += 1) expect((await links.originals(all[`${index}.md`]!))?.targets).toEqual({ a: String(index) });
    for (let index = 0; index < 8; index += 1) await links.remove(`${index}.md`);
  });

  it("keeps a comment somebody added without making a new version", async () => {
    await bring(p("x"), p("discuss"));
    const discussed = p(text("discuss", { type: "annotation", attrs: { id: "c9", annotationType: "inlineComment" } }));
    onPage()[1] = discussed;
    await edit("x", "y");
    await publish();
    expect(onPage()).toEqual([p("y"), discussed]);
    onPage()[0] = p(text("y", { type: "annotation", attrs: { id: "c8", annotationType: "inlineComment" } }));
    await edit("y", "z");
    expect((await refusal()).message).toContain("inline comments");
  });

  it("does not put pictures of a deleted page on the new one", async () => {
    fake.attachments.set("200", ["a.png"]);
    await bring(picture("file-a.png"), coloured("red"));
    fake.pages.clear();
    await publisher.publish({ path: FILE, spaceId: "7", parentId: null, pageId: null, pictures: new Map(), overwrite: null, baseHash: null });
    expect(JSON.stringify(onPage("100"))).not.toContain('contentId-200"');
    expect(onPage("100")[1]).toEqual(coloured("red"));
  });

  it("asks about a page that was made again but never got its pictures", async () => {
    fake.attachments.set("200", ["a.png"]);
    await bring(picture("file-a.png"), coloured("red"));
    fake.pages.clear();
    fake.failures.set("/wiki/rest/api/content/100/child/attachment", 500);
    const send = () => publisher.publish({ path: FILE, spaceId: "7", parentId: null, pageId: null, pictures: new Map(), overwrite: null, baseHash: null });
    await expect(send()).rejects.toThrow();
    fake.failures.clear();
    await send();
    expect(onPage("100")).toMatchObject([{ type: "mediaSingle" }, coloured("red")]);
  });

  it("still lets a newer import replace a doc after it was edited and published", async () => {
    await bring(p("x"), macro("jira", "a"));
    await edit("x", "y");
    await publish();
    fake.pages.set("200", { ...fake.pages.get("200")!, version: 9 });
    onPage()[0] = p("z");
    expect((await importer.run("200", { folder: "", children: true }))[0]).toMatchObject({ result: "updated" });
    expect(await read()).toContain("z");
  });

  it("never lets an import replace a diagram that was drawn from this doc", async () => {
    const png = new Uint8Array(Buffer.from("89504e470d0a1a0a", "hex"));
    await bring(p("x"));
    await edit("x", "```mermaid\nflowchart LR\n  A --> B\n```");
    const send = () => publisher.publish({ path: FILE, spaceId: null, parentId: null, pageId: null, pictures: new Map([[1, png]]), overwrite: null, baseHash: null });
    await send();
    await send();
    fake.pages.set("200", { ...fake.pages.get("200")!, version: 9 });
    expect((await importer.run("200", { folder: "", children: true }))[0]).toMatchObject({ result: "skipped" });
    expect(await read()).toContain("mermaid");
  });
});

describe("pushing a folder", () => {
  const options = { spaceId: null, canDraw: false };
  it("updates a page with macros nobody touched, without a warning", async () => {
    await bring(p("x"), macro("jira", "a"), panel);
    await edit("x", "y");
    const plan = await pusher.plan(options);
    expect(plan.steps).toMatchObject([{ action: "update", notes: [] }]);
    expect(await pusher.apply(plan.approval, options)).toMatchObject({ failed: null });
    expect(onPage()).toEqual([p("y"), macro("jira", "a"), panel]);
  });

  it("knows what a file moved by hand would lose", async () => {
    await bring(p("x"), coloured("Careful now"));
    await write((await read()).replace("Careful now", "Careful then"), "moved.md");
    await rm(join(root, FILE));
    expect((await pusher.plan(options)).steps).toMatchObject([{ action: "blocked", path: "moved.md", detail: expect.stringContaining("text colours") as string }]);
  });

  it("stops at an edited block and says which", async () => {
    await bring(p("x"), coloured("Careful now"));
    await edit("Careful now", "Careful then");
    expect((await pusher.plan(options)).steps).toMatchObject([{ action: "blocked", detail: expect.stringMatching(/Careful now.*text colours/) as string }]);
  });
});

describe("a hostile page", () => {
  it("nested deeper than anything can read does no harm", async () => {
    let deep = p("x");
    for (let depth = 0; depth < 800; depth += 1) deep = { type: "blockquote", content: [deep] };
    await bring(deep);
    for (const { path } of await store.list()) expect((await links.all())[path]?.originals).toBeTruthy();
  });

  it("cannot pass its text off as a macro of the same page", async () => {
    const content = [p("{kept:jira macro}"), macro("jira", "a"), p("{kept:jira macro 2}"), macro("jira} ![x](secret.png) {kept:x", "b"), p("end")];
    await write("private", "secret.png");
    await bring(...content);
    expect((await store.read(FILE)).assets).toEqual([]);
    await edit("end", "the end");
    await publish();
    expect(onPage()).toEqual([...content.slice(0, -1), p("the end")]);
    expect(uploads()).toEqual([]);
  });

  it("cannot break the preview with the name of a macro", async () => {
    await bring(macro('<img src=x onerror="alert(1)">', "a"));
    const html = (await store.read(FILE)).blocks.map((block) => block.html).join("");
    expect(html).not.toContain("<img");
    expect(html).toContain('class="macro kept"');
  });

  it("cannot name a file outside the folder Galley remembers pages in", async () => {
    await bring(p("x"), panel);
    const link = (await links.all())[FILE]!;
    expect(await links.originals({ ...link, originals: "../pages" })).toBeNull();
  });
});

it("says so when a page shows only the name of a macro", async () => {
  await bring(p("x"));
  await edit("x", "see {kept:jira macro}");
  const { approval } = await refusal();
  expect((await publish(approval)).notes).toMatchObject([{ level: "warning", message: expect.stringContaining("jira macro") as string }]);
});

it("turns a smart link card into a plain link without calling it a loss", async () => {
  const card: AdfNode = { type: "blockCard", attrs: { url: "https://example.com/a" } };
  expect((await bring(card, p("words"))).lost).toEqual([]);
  expect(await read()).toContain("https://example.com/a");
  await edit("words", "more words");
  await publish();
  expect(onPage()).toEqual([card, p("more words")]);
});
