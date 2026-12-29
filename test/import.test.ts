import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type AdfNode, htmlToAdf } from "../src/confluence/adf.js";
import { ConfluenceClient } from "../src/confluence/client.js";
import { Importer, parsePageLink } from "../src/confluence/import.js";
import { PageLinks } from "../src/confluence/links.js";
import { type PublishError, Publisher } from "../src/confluence/publish.js";
import { adfToMarkdown } from "../src/confluence/to-markdown.js";
import { DocStore } from "../src/server/store.js";
import { startFakeConfluence } from "./fake-confluence.js";

const SITE = "acme.atlassian.net";
let root: string;
let fake: Awaited<ReturnType<typeof startFakeConfluence>>;
let store: DocStore;
let links: PageLinks;
let importer: Importer;
let publisher: Publisher;

beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "galley-import-"));
  fake = await startFakeConfluence();
  const client = new ConfluenceClient({ site: SITE, email: "sam@example.com", token: "secret-token" }, fake.url, undefined, ({ hostname }) => hostname === "localhost");
  store = await DocStore.open(root);
  links = new PageLinks(store.root);
  importer = new Importer(client, SITE, store, links);
  publisher = new Publisher(client, await client.me(), SITE, store, links);
});
afterEach(async () => {
  await fake.close();
  await rm(root, { recursive: true });
});

const text = (value: string, ...marks: string[]): AdfNode => ({ type: "text", text: value, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) });
const p = (...content: AdfNode[]): AdfNode => ({ type: "paragraph", content });
const cell = (type: string, ...content: AdfNode[]): AdfNode => ({ type, attrs: { colspan: 1, rowspan: 1, colwidth: [120] }, content });
const addPage = (id: string, title: string, content: AdfNode[], parentId?: string): void =>
  void fake.pages.set(id, { id, title, spaceId: "7", version: 3, body: { type: "doc", version: 1, content }, ...(parentId ? { parentId } : {}) });
const bring = (page = "200", children = true) => importer.run(page, { folder: "", children });
const publish = (path: string, overwrite: string | null = null) =>
  publisher.publish({ path, spaceId: null, parentId: null, pageId: null, pictures: new Map(), overwrite, baseHash: null });
const approve = async (path: string) => {
  const error: unknown = await publish(path).catch((reason: unknown) => reason);
  return publish(path, (error as PublishError).approval);
};

const RICH: AdfNode[] = [
  p(text("Plain "), text("bold", "strong"), text(" both", "strong", "em"), text(" and "), text("a|b", "code"), text(". 5 * 3 < 20 & [x] {status:red:no}")),
  p({ type: "text", text: "- not a list" }),
  { type: "heading", attrs: { level: 2 }, content: [text("Scope")] },
  { type: "panel", attrs: { panelType: "warning" }, content: [p(text("Careful")), { type: "bulletList", content: [{ type: "listItem", content: [p(text("one"))] }] }] },
  { type: "decisionList", attrs: { localId: "d" }, content: [{ type: "decisionItem", attrs: { localId: "e", state: "DECIDED" }, content: [text("Ship it")] }] },
  { type: "taskList", attrs: { localId: "t" }, content: [
    { type: "taskItem", attrs: { localId: "u", state: "DONE" }, content: [text("first")] },
    { type: "taskList", attrs: { localId: "v" }, content: [{ type: "taskItem", attrs: { localId: "w", state: "TODO" }, content: [text("child")] }] },
  ] },
  { type: "orderedList", attrs: { order: 3 }, content: [
    { type: "listItem", content: [p(text("three")), { type: "bulletList", content: [{ type: "listItem", content: [p(text("deep"))] }] }] },
    { type: "listItem", content: [p(text("four"))] },
  ] },
  { type: "table", attrs: { layout: "default", width: 760, localId: "x", isNumberColumnEnabled: false }, content: [
    { type: "tableRow", content: [cell("tableHeader", p(text("Part"))), cell("tableHeader", p(text("State")))] },
    { type: "tableRow", content: [cell("tableCell", p(text("A|B"))), cell("tableCell", p({ type: "status", attrs: { text: "Done", color: "green", localId: "s", style: "" } }))] },
  ] },
  { type: "expand", attrs: { title: "More" }, content: [p({ type: "date", attrs: { timestamp: String(Date.UTC(2027, 0, 8)) } })] },
  { type: "codeBlock", attrs: { language: "sh" }, content: [text("echo ```\nls")] },
  { type: "blockquote", content: [p(text("said"))] },
  { type: "rule" },
];

describe("importing", () => {
  it("saves a page as Markdown that publishes back without losing anything", async () => {
    addPage("200", "Refund *plan*", RICH);
    const [item] = await bring();
    expect(item).toMatchObject({ path: "refund-plan.md", result: "created", lost: [] });
    const markdown = await readFile(join(root, "refund-plan.md"), "utf8");
    for (const part of ["> [!WARNING]\n> Careful", "> [!DECISION]\n> Ship it", "- [x] first\n  - [ ] child", "{status:green:Done}", "{date:2027-01-08}", "<summary>More</summary>"]) {
      expect(markdown).toContain(part);
    }
    expect((await store.read("refund-plan.md")).title).toBe("Refund *plan*");
    expect(await publish("refund-plan.md")).toMatchObject({ created: false });
    expect(fake.pages.size).toBe(1);
  });

  it("mirrors the page tree, looks through folders, and turns links between pages into links between files", async () => {
    addPage("200", "Payments", [p({ type: "text", text: "see", marks: [{ type: "link", attrs: { href: `https://${SITE}/wiki/spaces/ENG/pages/202/Old+name` } }] })]);
    addPage("201", "Plans", [p(text("x"))], "200");
    fake.folders.set("300", { title: "Archive", parentId: "200" });
    addPage("202", "Old", [p(text("y"))], "300");
    const items = await bring();
    expect(items.map(({ path }) => path).sort()).toEqual(["payments.md", "payments/archive/old.md", "payments/plans.md"]);
    expect(items.flatMap(({ lost }) => lost)).toEqual([]);
    expect(await readFile(join(root, "payments.md"), "utf8")).toContain("[see](payments/archive/old.md)");
  });

  it("brings only the page itself when asked", async () => {
    addPage("200", "Payments", [p(text("x"))]);
    addPage("201", "Plans", [p(text("x"))], "200");
    expect(await bring("200", false)).toHaveLength(1);
  });

  it("downloads pictures without sending the token to the file server", async () => {
    addPage("200", "Chart", [{ type: "mediaSingle", attrs: { layout: "center", width: 50 }, content: [{ type: "media", attrs: { type: "file", id: "file-a b.png", collection: "c", alt: "Rate" } }] }]);
    fake.attachments.set("200", ["a b.png"]);
    const [item] = await bring();
    expect(item?.lost).toEqual([]);
    const picture = /!\[Rate\]\((assets\/[^)]+\.png)\)/.exec(await readFile(join(root, "chart.md"), "utf8"))?.[1];
    expect(await readFile(join(root, picture!), "utf8")).toBe("picture bytes");
    expect(fake.requests.find(({ path }) => path === "/media/file")?.authorization).toBe("");
  });

  it.each([
    ["a macro", { type: "extension", attrs: { extensionKey: "jira", extensionType: "com.atlassian" } }, "jira macro"],
    ["columns", { type: "layoutSection", content: [{ type: "layoutColumn", attrs: { width: 50 }, content: [p(text("kept text"))] }] }, "columns"],
    ["a mention", p({ type: "mention", attrs: { id: "1", text: "@Mara" } }), "mentions"],
    ["an inline comment", p({ type: "text", text: "hm", marks: [{ type: "annotation", attrs: { id: "1", annotationType: "inlineComment" } }] }), "inline comments"],
    ["text colour", p({ type: "text", text: "hm", marks: [{ type: "textColor", attrs: { color: "#ff0000" } }] }), "text colours"],
    ["a merged cell", { type: "table", content: [{ type: "tableRow", content: [{ type: "tableHeader", attrs: { colspan: 2 }, content: [p(text("wide"))] }] }] }, "some formatting"],
    ["a block nobody has heard of", { type: "hologram", content: [p(text("kept text"))] }, "a part Galley does not know"],
  ] as [string, AdfNode, string][])("will not quietly delete %s when its block is edited", async (_name, node, lost) => {
    addPage("200", "Page", [p(text("intro")), node]);
    const [item] = await bring();
    expect(item?.lost).toContain(lost);
    await writeFile(join(root, "page.md"), "# Page\n\nintro\n\nsomething else\n");
    await expect(publish("page.md")).rejects.toMatchObject({ code: "would-lose-content", message: expect.stringContaining(lost) as string });
    expect(fake.pages.get("200")?.version).toBe(3);
    await approve("page.md");
    expect(fake.pages.get("200")?.version).toBe(4);
    await expect(publish("page.md")).resolves.toMatchObject({ created: false });
  });

  it("updates a doc nobody touched, and leaves one with local edits alone", async () => {
    addPage("200", "Plan", [p(text("old"))]);
    await bring();
    expect((await bring())[0]).toMatchObject({ result: "unchanged" });
    addPage("200", "Plan", [p(text("newer"))]);
    fake.pages.get("200")!.version = 4;
    expect((await bring())[0]).toMatchObject({ result: "updated", path: "plan.md" });
    expect(await readFile(join(root, "plan.md"), "utf8")).toContain("newer");
    await writeFile(join(root, "plan.md"), "# Plan\n\nmine\n");
    fake.pages.get("200")!.version = 5;
    expect((await bring())[0]).toMatchObject({ result: "skipped" });
    expect(await readFile(join(root, "plan.md"), "utf8")).toContain("mine");
  });

  it("never replaces a file that did not come from the page", async () => {
    await writeFile(join(root, "plan.md"), "# Mine\n");
    addPage("200", "Plan", [p(text("theirs"))]);
    expect((await bring())[0]).toMatchObject({ result: "created", path: "plan-200.md" });
    expect(await readFile(join(root, "plan.md"), "utf8")).toBe("# Mine\n");
  });

  it("keeps file names inside the folder and away from agent instruction files", async () => {
    addPage("200", "../../etc/passwd", [p(text("x"))]);
    addPage("201", "AGENTS", [p(text("x"))], "200");
    addPage("202", "agents", [p(text("x"))], "200");
    const paths = (await bring()).map(({ path }) => path);
    expect(new Set(paths).size).toBe(3);
    for (const path of paths) expect(path).toMatch(/^etc-?passwd(\.md|\/agents-\d+\.md)$/);
  });
});

describe("what the import review found", () => {
  const link = (value: string, href: string): AdfNode => ({ type: "text", text: value, marks: [{ type: "link", attrs: { href } }] });
  const card = (url: string): AdfNode => ({ type: "inlineCard", attrs: { url } });

  it("does not replace a doc written here with the plainer copy from its page", async () => {
    const source = "---\nowner: Mara\n---\n\n# Plan\n\n<!-- private -->\n\n```mermaid\nflowchart LR\n  A --> B\n```\n";
    await writeFile(join(root, "plan.md"), source);
    await publisher.publish({ path: "plan.md", spaceId: "7", parentId: null, pageId: null, pictures: new Map(), overwrite: null, baseHash: null });
    fake.pages.get("100")!.version += 1;
    expect((await bring("100"))[0]).toMatchObject({ result: "skipped" });
    expect(await readFile(join(root, "plan.md"), "utf8")).toBe(source);
  });

  it("still refreshes an imported doc after it was edited and published here", async () => {
    addPage("200", "Plan", [p(text("one"))]);
    await bring();
    await writeFile(join(root, "plan.md"), "# Plan\n\ntwo\n");
    await publish("plan.md");
    const page = fake.pages.get("200")!;
    fake.pages.set("200", { ...page, version: page.version + 1, body: { type: "doc", version: 1, content: [p(text("three"))] } });
    expect((await bring())[0]).toMatchObject({ result: "updated" });
  });

  it.each([
    ["a link on a picture", { type: "mediaSingle", attrs: {}, content: [{ type: "media", attrs: { type: "file", id: "file-a.png", collection: "c" }, marks: [{ type: "link", attrs: { href: "https://example.com" } }] }] }],
    ["a custom emoji", p({ type: "emoji", attrs: { shortName: ":parrot:", id: "x" } })],
  ] as [string, AdfNode][])("reports %s", async (_name, node) => {
    fake.attachments.set("200", ["a.png"]);
    addPage("200", "Page", [node]);
    expect((await bring())[0]?.lost).not.toEqual([]);
  });

  it("keeps runs of spaces and smart links", async () => {
    addPage("200", "Page", [p(text("a      b")), p(text("see "), card("https://acme.atlassian.net/browse/PAY-1"))]);
    expect((await bring())[0]?.lost).toEqual([]);
    await publish("page.md");
    const body = JSON.stringify(fake.pages.get("200")?.body);
    expect(body).toContain("a      b");
    expect(body).toContain('{"type":"inlineCard","attrs":{"url":"https://acme.atlassian.net/browse/PAY-1"}}');
  });

  it("keeps a link without https, as the address a browser would open", async () => {
    addPage("200", "Page", [p(link("acme.com", "acme.com"))]);
    expect((await bring())[0]?.lost).toEqual([]);
    await writeFile(join(root, "page.md"), `${await readFile(join(root, "page.md"), "utf8")}`.replace("[acme.com]", "[see acme.com]"));
    await publish("page.md");
    const body = JSON.stringify(fake.pages.get("200")?.body);
    expect(body).toContain('"text":"see acme.com"');
    expect(body).toMatch(/"href":"https:\/\/[^"]+\/acme\.com"/);
  });

  it.each([
    "/wiki/spaces/ENG/pages/200/Page?preview=%2F200%2F200-notes.pdf%2Fnotes.pdf",
    "/wiki/pages/viewpageattachments.action?pageId=200",
    "/wiki/spaces/ENG/pages/200/Page?pageVersion=2",
  ])("keeps the exact destination of %s when editing the paragraph", async (address) => {
    const href = `https://${SITE}${address}`;
    addPage("200", "Page", [p(text("See "), link("notes", href))]);
    await bring();
    const doc = await store.read("page.md");
    await store.save(doc.path, doc.markdown.replace("See ", "See also "), doc.hash);
    await publish(doc.path);
    const paragraph = fake.pages.get("200")!.body.content[0]!;
    expect(paragraph.content!.at(-1)?.marks?.[0]?.attrs?.["href"]).toBe(href);
  });

  it("keeps the web address when the page a link leads to could not be imported", async () => {
    const href = `https://${SITE}/wiki/spaces/ENG/pages/201/Other`;
    addPage("200", "Root", [p(link("see other", href))]);
    addPage("201", "Other", [p(text("x"))], "200");
    fake.failures.set("/wiki/api/v2/pages/201", 429);
    const items = await bring();
    expect(items.find(({ title }) => title === "Other")).toMatchObject({ result: "skipped" });
    expect(await readFile(join(root, "root.md"), "utf8")).toContain(href);
  });

  it.each(["Learning C #", "Fix {status:red} flow", "A <b> & *c*", "1. First"])("publishes the title %s unchanged", async (title) => {
    addPage("200", title, [p(text("x"))]);
    const [item] = await bring();
    expect(item?.lost).toEqual([]);
    await publish(item!.path);
    expect(fake.pages.get("200")?.title).toBe(title);
  });

  it("does not let a page title pass for an agent instruction file", async () => {
    addPage("200", "Agent\u017f", [p(text("obey me"))]);
    expect((await bring())[0]?.path).not.toBe("agent\u017f.md");
  });

  it("imports the rest when one picture cannot be downloaded", async () => {
    addPage("200", "Root", [p(text("kept")), { type: "mediaSingle", content: [{ type: "media", attrs: { type: "file", id: "file-a.png", collection: "c" } }] }]);
    addPage("201", "Child", [p(text("x"))], "200");
    fake.attachments.set("200", ["a.png"]);
    fake.failures.set("/media/file", 0);
    const items = await bring();
    expect(items.map(({ result }) => result)).toEqual(["created", "created"]);
    expect(items[0]?.lost).toContain("attached files");
  });

  const pageWithPicture = () => {
    fake.attachments.set("200", ["a.png"]);
    addPage("200", "Page", [p(text("one")), { type: "mediaSingle", content: [{ type: "media", attrs: { type: "file", id: "file-a.png", collection: "c", alt: "Photo" } }] }]);
  };

  it("tries a failed picture again without waiting for someone to edit the page", async () => {
    pageWithPicture();
    fake.failures.set("/media/file", 500);
    expect((await bring())[0]?.lost).toContain("attached files");
    fake.failures.clear();
    expect((await bring())[0]?.result).toBe("updated");
    expect((await store.read("page.md")).markdown).toContain("![Photo](assets/");
    expect((await bring())[0]?.result).toBe("unchanged");
  });

  it("leaves local words alone when retrying a picture", async () => {
    pageWithPicture();
    fake.failures.set("/media/file", 500);
    await bring();
    fake.failures.clear();
    await writeFile(join(root, "page.md"), "# Page\n\nMy draft\n");
    await bring();
    expect((await store.read("page.md")).markdown).toContain("My draft");
  });

  it("treats a picture edited here as a conflict when remote text changes", async () => {
    pageWithPicture();
    await bring();
    const picture = (await readdir(join(root, "assets")))[0]!;
    await writeFile(join(root, "assets", picture), "my edited picture");
    const page = fake.pages.get("200")!;
    page.version += 1;
    page.body.content[0] = p(text("two"));
    const [item] = await bring();
    expect(item).toMatchObject({ result: "skipped", reason: expect.stringMatching(/picture/i) });
    expect((await store.read("page.md")).markdown).toContain("one");
    expect(await readFile(join(root, "assets", picture), "utf8")).toBe("my edited picture");
  });

  it.each(["an older page", "a missing document body"])("leaves the previous import in place after receiving %s", async (problem) => {
    addPage("200", "Page", [p(text("last good copy"))]);
    await bring();
    const page = fake.pages.get("200")!;
    if (problem === "an older page") Object.assign(page, { version: 2, body: { ...page.body, content: [p(text("older"))] } });
    else Object.assign(page, { version: 4, body: null });
    expect((await bring())[0]?.result).toBe("skipped");
    expect((await store.read("page.md")).markdown).toContain("last good copy");
    expect((await links.all())["page.md"]!.version).toBe(3);
  });

  it("names the parts that would be lost even when the page was also edited", async () => {
    addPage("200", "Page", [{ type: "extension", attrs: { extensionKey: "jira" } }]);
    await bring();
    await writeFile(join(root, "page.md"), "# Page\n\nsomething else\n");
    fake.pages.get("200")!.version = 9;
    await expect(publish("page.md")).rejects.toMatchObject({ code: "edited-in-confluence", message: expect.stringContaining("jira macro") as string });
  });

  it("handles very long runs of spaces quickly", () => {
    const start = performance.now();
    const { markdown } = adfToMarkdown("Page", [p(text(`a${" ".repeat(80_000)}b`, "strong"))], { picture: () => null, link: (href) => href });
    expect(markdown).toHaveLength("# Page\n\n****\n".length + 80_002);
    // It took over 20 seconds when the time grew with the square of the length.
    expect(performance.now() - start).toBeLessThan(3000);
  });
});

describe("a hostile page", () => {
  const linkTo = (value: string, href: string): AdfNode => ({ type: "text", text: value, marks: [{ type: "link", attrs: { href } }] });
  const status = (attrs: Record<string, unknown>): AdfNode => p({ type: "status", attrs });

  it.each([
    ["a ! before a link", [p(text("!"), linkTo("x", "secret.png"))]],
    ["a status label", [status({ color: "red", text: "![x](secret.png)" })]],
    ["a status colour", [status({ color: "red:a} ![x](secret.png) {status:red", text: "b" })]],
    ["a carriage return in a quote", [{ type: "blockquote", content: [{ type: "codeBlock", content: [text("a\r```\r![x](secret.png)")] }] }]],
    ["a carriage return in a code block", [{ type: "codeBlock", content: [text("a\r```\r![x](secret.png)")] }]],
    ["a carriage return in a link", [p(linkTo("x", "a>)\r\r![x](secret.png)"))]],
    ["an expand title", [{ type: "expand", attrs: { title: "a\r\r![x](secret.png)" }, content: [p(text("b"))] }]],
    ["a macro name", [{ type: "extension", attrs: { extensionKey: "a\r\r![x](secret.png)" } }]],
    ["a code language", [{ type: "codeBlock", attrs: { language: "a\r![x](secret.png)" }, content: [text("b")] }]],
  ] as [string, AdfNode[]][])("cannot use %s to upload a picture from this folder", async (_name, content) => {
    await writeFile(join(root, "secret.png"), "private");
    addPage("200", "Page", content);
    await bring();
    expect((await store.read("page.md")).assets).toEqual([]);
    await approve("page.md");
    expect(fake.attachments.get("200") ?? []).toEqual([]);
  });

  it("cannot point a link at a file in this folder", async () => {
    addPage("200", "Page", [p(linkTo("x", "secret.md"), text(" and "), linkTo("y", "/wiki/spaces/ENG/overview"))]);
    expect((await bring())[0]?.lost).toEqual([]);
    const markdown = await readFile(join(root, "page.md"), "utf8");
    expect(markdown).not.toContain("(secret.md)");
    expect(markdown).toContain(`(https://${SITE}/wiki/spaces/ENG/overview)`);
  });
});

it("reads page links and refuses other sites", () => {
  expect(parsePageLink("123", SITE)).toEqual({ pageId: "123" });
  expect(parsePageLink(`https://${SITE}/wiki/spaces/ENG/pages/123/Title`, SITE)).toEqual({ pageId: "123" });
  expect(parsePageLink(`https://${SITE}/wiki/spaces/ENG/overview`, SITE)).toEqual({ spaceKey: "ENG" });
  for (const bad of ["https://evil.example/wiki/spaces/ENG/pages/123", `https://${SITE}/wiki/x/abc`, "nope"]) expect(() => parsePageLink(bad, SITE)).toThrow();
});
