import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type AdfNode, htmlToAdf } from "../src/confluence/adf.js";
import { ConfluenceClient } from "../src/confluence/client.js";
import { Importer } from "../src/confluence/import.js";
import { PageLinks } from "../src/confluence/links.js";
import { Publisher } from "../src/confluence/publish.js";
import { DocStore } from "../src/server/store.js";
import { startFakeConfluence } from "./fake-confluence.js";
import { type Kit, openKit } from "./mirror-kit.js";

const SITE = "acme.atlassian.net";
const SOURCE = '<mxfile><diagram name="Main"><mxGraphModel><root><mxCell id="0"/></root></mxGraphModel></diagram></mxfile>';
const p = (text: string): AdfNode => ({ type: "paragraph", content: [{ type: "text", text }] });
const macro = (attrs: Record<string, unknown>, type = "extension"): AdfNode => ({ type, attrs });
const usual = (diagramName: string, more: Record<string, unknown> = {}): AdfNode =>
  macro({ extensionType: "com.atlassian.confluence.macro.core", extensionKey: "drawio", parameters: { macroParams: { diagramName: { value: diagramName }, ...more }, macroMetadata: { title: "draw.io Diagram" } } });

beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);

describe("importing a page with draw.io diagrams", () => {
  let root: string;
  let fake: Awaited<ReturnType<typeof startFakeConfluence>>;
  let store: DocStore;
  let links: PageLinks;
  let client: ConfluenceClient;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "galley-drawio-"));
    fake = await startFakeConfluence();
    client = new ConfluenceClient({ site: SITE, email: "sam@example.com", token: "secret-token" }, fake.url, undefined, ({ hostname }) => hostname === "localhost");
    store = await DocStore.open(root);
    links = new PageLinks(store.root);
  });
  afterEach(async () => {
    await fake.close();
    await rm(root, { recursive: true });
  });

  const addPage = (id: string, content: AdfNode[], files: Record<string, string> = {}): void => {
    fake.pages.set(id, { id, title: "Orders", spaceId: "7", version: 3, body: { type: "doc", version: 1, content } });
    fake.attachments.set(id, Object.keys(files));
    for (const [name, content] of Object.entries(files)) fake.contents.set(name, content);
  };
  const bring = async () => (await new Importer(client, SITE, store, links).run("200", { folder: "", children: false }))[0]!;
  const saved = (path: string | null | undefined): Promise<string> => readFile(join(root, path ?? "missing"), "utf8");

  it.each([
    ["the usual form", usual("Order flow")],
    ["parameters without a value around them", macro({ extensionKey: "drawio", parameters: { macroParams: { diagramName: "Order flow" } } })],
    ["an app's own form", macro({ extensionType: "com.atlassian.ecosystem", extensionKey: "1a2b/3c4d/static/diagram", parameters: { extensionTitle: "draw.io Diagram", guestParams: { diagramName: "Order flow" } } })],
    ["a long key", macro({ extensionKey: "com.mxgraph.confluence.plugins.diagramly__drawio", parameters: { diagramName: "Order flow" } })],
    ["other letter case", macro({ extensionKey: "drawIO", parameters: { macroParams: { DiagramName: { value: "order FLOW" } } } })],
    ["only a name to show", macro({ extensionKey: "drawio", parameters: { macroParams: { diagramDisplayName: { value: "Order flow" } } } })],
    ["one inside a column", { type: "layoutSection", content: [{ type: "layoutColumn", attrs: { width: 50 }, content: [usual("Order flow")] }] }],
    ["one with a body", { ...macro({ extensionKey: "drawio", parameters: { macroParams: { diagramName: { value: "Order flow" } } } }, "bodiedExtension"), content: [p("caption")] }],
  ] as [string, AdfNode][])("saves the diagram beside the pictures: %s", async (_name, node) => {
    addPage("200", [p("intro"), node], { "Order flow": SOURCE, "Order flow.png": "small picture" });
    const item = await bring();
    expect(item).toMatchObject({ result: "created", diagrams: [{ problem: "" }] });
    expect(item.diagrams?.[0]?.file).toMatch(/^assets\/order-flow-[\w-]+\.drawio$/);
    expect(await saved(item.diagrams?.[0]?.file)).toBe(SOURCE);
    expect(await saved(item.diagrams?.[0]?.preview)).toBe("small picture");
  });

  it.each(["Order flow.drawio", "Order flow.xml", "Order flow.drawio.xml"])("finds a source that is attached as %s", async (name) => {
    addPage("200", [usual("Order flow")], { [name]: SOURCE });
    expect(await bring()).toMatchObject({ diagrams: [{ name: "Order flow", preview: null, problem: "" }] });
  });

  it("keeps the macro in the doc, and sends it back as it was", async () => {
    const node = usual("Order flow");
    addPage("200", [p("intro"), node], { "Order flow": SOURCE });
    await bring();
    const markdown = await readFile(join(root, "orders.md"), "utf8");
    expect(markdown).toContain("{kept:drawio macro}");
    await writeFile(join(root, "orders.md"), markdown.replace("intro", "a new intro"));
    const publisher = new Publisher(client, await client.me(), SITE, store, links);
    await publisher.publish({ path: "orders.md", spaceId: null, parentId: null, pageId: null, pictures: new Map(), overwrite: null, baseHash: null });
    expect(fake.pages.get("200")?.body.content.at(-1)).toEqual(node);
    expect((await links.all())["orders.md"]?.diagrams).toHaveLength(1);
  });

  it("takes a diagram that another page holds from there", async () => {
    addPage("300", [], { Shared: SOURCE });
    addPage("200", [usual("Shared", { pageId: { value: "300" } })]);
    expect(await saved((await bring()).diagrams?.[0]?.file)).toBe(SOURCE);
  });

  it.each([
    ["has no source on the page", [usual("Order flow")], {}, /not attached/],
    ["is not a draw.io file", [usual("Order flow")], { "Order flow": "<html>Sign in</html>" }, /not a draw\.io file/],
    ["has a macro without a name", [macro({ extensionKey: "drawio" })], {}, /does not say/],
  ] as [string, AdfNode[], Record<string, string>, RegExp][])("still imports a page whose diagram %s, and says so", async (_name, content, files, problem) => {
    addPage("200", [p("intro"), ...content], files);
    const item = await bring();
    expect(item).toMatchObject({ result: "created", diagrams: [{ file: null, problem: expect.stringMatching(problem) as string }] });
    expect(await readFile(join(root, "orders.md"), "utf8")).toContain("intro");
  });

  it.each(["/wiki/api/v2/pages/200/attachments", "/wiki/rest/api/content/200/child/attachment/att-Flow/download"])("still imports the page when Confluence refuses %s, and gets the diagram the next time", async (path) => {
    addPage("200", [p("intro"), usual("Flow")], { Flow: SOURCE });
    fake.failures.set(path, 403);
    expect(await bring()).toMatchObject({ result: "created", diagrams: [{ file: null }] });
    fake.failures.clear();
    expect(await bring()).toMatchObject({ result: "unchanged", diagrams: [{ problem: "" }] });
  });

  it("saves a diagram once when the page shows it twice", async () => {
    addPage("200", [usual("Flow"), p("again"), usual("Flow")], { Flow: SOURCE });
    expect((await bring()).diagrams).toHaveLength(1);
  });

  it("does not mention diagrams on a page without them", async () => {
    addPage("200", [p("intro"), macro({ extensionKey: "jira" })]);
    expect((await bring()).diagrams).toBeUndefined();
  });
});

describe("syncing pages with draw.io diagrams", () => {
  let kit: Kit;
  beforeEach(async () => void (kit = await openKit()));
  afterEach(() => kit.close());

  it("gets the diagrams of a page that was copied before Galley knew about them", async () => {
    kit.addPage("202", "Refunds", "", "201", [usual("Flow")]);
    kit.fake.attachments.set("202", ["Flow"]);
    kit.fake.contents.set("Flow", SOURCE);
    await kit.start();
    const all = JSON.parse(await readFile(kit.linksFile, "utf8")) as Record<string, { diagrams?: { file: string }[]; pageId: string }>;
    const own = Object.values(all).find(({ pageId }) => pageId === "202")!;
    const file = own.diagrams?.[0]?.file ?? "";
    expect(await readFile(file, "utf8")).toBe(SOURCE);
    await rm(file);
    delete own.diagrams;
    await writeFile(kit.linksFile, JSON.stringify(all));
    expect((await kit.sync()).changes).toEqual([]);
    expect(await readFile(file, "utf8")).toBe(SOURCE);
  });

  it("says which diagram could not be copied, and copies the page", async () => {
    kit.addPage("202", "Refunds", "", "201", [p("refund text"), usual("Flow")]);
    const view = await kit.start();
    expect(view.error).toMatch(/"Flow" of "Refunds" was not copied/);
    expect(view.order.some((path) => path.endsWith("refunds.md"))).toBe(true);
  });
});

