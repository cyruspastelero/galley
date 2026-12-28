import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type AdfNode, htmlToAdf } from "../src/confluence/adf.js";
import { ConfluenceClient, parseSite } from "../src/confluence/client.js";
import { PageLinks } from "../src/confluence/links.js";
import { type PublishError, Publisher, type PublishRequest, type PublishResult } from "../src/confluence/publish.js";
import { DocStore } from "../src/server/store.js";
import { startFakeConfluence } from "./fake-confluence.js";

const require = createRequire(import.meta.url);
const Ajv = (require("ajv-draft-04") as { default: new (options: object) => { compile(schema: unknown): ((data: unknown) => boolean) & { errors?: unknown } } }).default;
const isValidAdf = new Ajv({ strict: false }).compile(require("@atlaskit/adf-schema/dist/json-schema/v1/full.json"));

const PNG = new Uint8Array(Buffer.from("89504e470d0a1a0a", "hex"));
let root: string;
let fake: Awaited<ReturnType<typeof startFakeConfluence>>;
let publisher: Publisher;
let links: PageLinks;

// The first call loads Atlassian's whole schema package, which takes seconds on a busy machine.
beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "galley-publish-"));
  await cp("examples/handbook", root, { recursive: true });
  fake = await startFakeConfluence();
  const client = new ConfluenceClient({ site: "acme.atlassian.net", email: "sam@example.com", token: "secret-token" }, fake.url);
  const store = await DocStore.open(root);
  links = new PageLinks(store.root);
  publisher = new Publisher(client, await client.me(), "acme.atlassian.net", store, links);
});
afterEach(async () => {
  await fake.close();
  await rm(root, { recursive: true });
});

const publish = (path: string, options: Partial<PublishRequest> = {}): Promise<PublishResult> =>
  publisher.publish({ path, spaceId: "7", parentId: null, pageId: null, pictures: new Map(), overwrite: null, baseHash: null, ...options });
/** Publishes, reads what it asks, and agrees to exactly that. */
const approve = async (path: string, options: Partial<PublishRequest> = {}): Promise<PublishResult> =>
  publish(path, { ...options, overwrite: await approvalFor(path, options) });
const approvalFor = (path: string, options: Partial<PublishRequest> = {}): Promise<string> =>
  publish(path, options).then(
    () => Promise.reject(new Error("It did not ask.")),
    (error: unknown) => (error as PublishError).approval,
  );
const find = (nodes: AdfNode[], type: string): AdfNode[] =>
  nodes.flatMap((node) => [...(node.type === type ? [node] : []), ...find(node.content ?? [], type)]);
const only = () => [...fake.pages.values()][0]!;

describe("publishing", () => {
  it("creates the page as the connected person, with a body Atlassian's schema accepts", async () => {
    const result = await publish("plans/instant-refunds.md", { pictures: new Map([[1, PNG]]) });
    expect(result).toMatchObject({ created: true, isAuthor: true, personName: "Sam Reyes", title: "Instant refunds" });
    expect(result.url).toBe("https://acme.atlassian.net/wiki/spaces/ENG/pages/100");
    expect(isValidAdf(only().body), JSON.stringify(isValidAdf.errors)).toBe(true);
    expect(new Set(fake.requests.map((request) => request.authorization))).toEqual(
      new Set([`Basic ${Buffer.from("sam@example.com:secret-token").toString("base64")}`]),
    );
    for (const [type, amount] of [["panel", 2], ["status", 5], ["taskItem", 6], ["table", 1], ["expand", 1], ["decisionItem", 1]] as const) {
      expect(find(only().body.content, type), type).toHaveLength(amount);
    }
  });

  it.each(["runbooks/refund-timeouts.md", "decisions/partial-refunds.md"])("sends a valid body for %s", async (path) => {
    await publish(path);
    expect(isValidAdf(only().body), JSON.stringify(isValidAdf.errors)).toBe(true);
  });

  it("puts uploaded diagrams and pictures where their markers were", async () => {
    await publish("plans/instant-refunds.md", { pictures: new Map([[1, PNG]]) });
    expect(fake.attachments.get("100")).toEqual(["diagram-1.png"]);
    expect(find(only().body.content, "media")[0]?.attrs).toMatchObject({ id: "file-diagram-1.png", collection: "contentId-100" });
    expect(JSON.stringify(only().body)).not.toContain("galley.invalid");
  });

  it("shows a diagram at the size it was drawn, not at the doubled size of the file", async () => {
    const drawn = new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d494844520000025800000190", "hex"));
    await publish("plans/instant-refunds.md", { pictures: new Map([[1, drawn]]) });
    expect(find(only().body.content, "mediaSingle")[0]?.attrs).toMatchObject({ width: 300, widthType: "pixel" });
    expect(find(only().body.content, "media")[0]?.attrs).toMatchObject({ width: 300, height: 200 });
    expect(isValidAdf(only().body), JSON.stringify(isValidAdf.errors)).toBe(true);
  });

  it("never publishes a doc it could not format", async () => {
    await writeFile(join(root, "deep.md"), `${"> ".repeat(5000)}x`);
    await expect(publish("deep.md")).rejects.toMatchObject({ code: "cannot-format" });
    expect(fake.pages.size).toBe(0);
  });

  it("does not double a diagram that came back through an import", async () => {
    const file = new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d494844520000025800000190", "hex"));
    await writeFile(join(root, "diagram-1-ab12cd34.png"), file);
    await writeFile(join(root, "back.md"), "# Back\n\n![](diagram-1-ab12cd34.png)");
    await publish("back.md");
    expect(find(only().body.content, "mediaSingle")[0]?.attrs).toMatchObject({ width: 300 });
  });

  it("keeps a marker and warns when a diagram was not drawn", async () => {
    const { notes } = await publish("plans/instant-refunds.md");
    expect(notes.map((note) => note.message).join()).toContain("[Diagram 1] was not uploaded");
    expect(JSON.stringify(only().body)).toContain('"text":"[Diagram 1]","marks":[{"type":"strong"}]');
  });

  it("updates the same page the second time", async () => {
    await publish("decisions/partial-refunds.md");
    await writeFile(join(root, "decisions/partial-refunds.md"), "# New title\n\nShorter.");
    expect((await publish("decisions/partial-refunds.md", { spaceId: null })).created).toBe(false);
    expect(fake.pages.size).toBe(1);
    expect(only()).toMatchObject({ title: "New title", version: 2 });
  });

  it("does not overwrite an edit made in Confluence unless told to", async () => {
    await publish("decisions/partial-refunds.md");
    fake.pages.set("100", { ...only(), version: 5, title: "Edited there" });
    await expect(publish("decisions/partial-refunds.md")).rejects.toMatchObject({ code: "edited-in-confluence" });
    expect(only().title).toBe("Edited there");
    await approve("decisions/partial-refunds.md");
    expect(only().version).toBe(6);
  });

  it("makes one page when the button is pressed twice", async () => {
    const results = await Promise.allSettled([publish("decisions/partial-refunds.md"), publish("decisions/partial-refunds.md")]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(fake.pages.size).toBe(1);
  });

  it("nests pages like folders and links to docs already published", async () => {
    await writeFile(join(root, "decisions.md"), "# Decisions");
    await publish("decisions.md");
    await publish("decisions/partial-refunds.md", { spaceId: null });
    expect(fake.pages.get("101")?.parentId).toBe("100");
    await publish("plans/instant-refunds.md");
    expect(JSON.stringify(fake.pages.get("102")?.body)).toContain("https://acme.atlassian.net/wiki/spaces/ENG/pages/101");
  });

  it("ignores page links planted in the docs folder", async () => {
    await publish("decisions/partial-refunds.md");
    await mkdir(join(root, ".galley"), { recursive: true });
    const planted = { pageId: "100", spaceId: "7", site: "acme.atlassian.net", url: "javascript:alert(1)", version: 1, hash: "" };
    await writeFile(join(root, ".galley/confluence.json"), JSON.stringify({ "plans/instant-refunds.md": planted, "runbooks.md": planted }));
    await publish("plans/instant-refunds.md");
    await expect(publish("runbooks/refund-timeouts.md", { spaceId: null })).rejects.toMatchObject({ code: "needs-space" });
    expect(fake.pages.get("100")?.title).toBe("Partial refunds use the standard route");
  });

  it("does not publish text the reader has not seen", async () => {
    await expect(publish("decisions/partial-refunds.md", { baseHash: "older" })).rejects.toMatchObject({ code: "changed-locally" });
    expect(fake.pages.size).toBe(0);
  });

  it("keeps every link when two writers save at once", async () => {
    const link = { pageId: "1", spaceId: "7", site: "acme.atlassian.net", url: "", version: 1, hash: "" };
    const others = Array.from({ length: 8 }, (_, index) => new PageLinks(links["root"]).set(`${index}.md`, link));
    await Promise.all(others);
    expect(Object.keys(await links.all())).toHaveLength(8);
  });

  it("asks for a space the first time and writes nothing into the docs folder", async () => {
    await expect(publish("decisions/partial-refunds.md", { spaceId: null })).rejects.toMatchObject({ code: "needs-space" });
    await publish("decisions/partial-refunds.md");
    expect(await readdir(root)).not.toContain(".galley");
    const config = join(process.env["XDG_CONFIG_HOME"] ?? "", "galley/pages.json");
    expect(await readFile(config, "utf8")).not.toContain("secret-token");
  });
});

describe("a doc whose page is already in Confluence", () => {
  const TITLE = "Partial refunds use the standard route";
  const DOC = "decisions/partial-refunds.md";
  const existing = (title = TITLE) =>
    void fake.pages.set("500", { id: "500", title, spaceId: "7", version: 3, body: { type: "doc", version: 1, content: [] } });

  it("finds the page by its title and asks before replacing it", async () => {
    existing();
    await expect(publish(DOC)).rejects.toMatchObject({ code: "page-exists", url: expect.stringContaining("/pages/500") as string });
    expect(fake.pages.size).toBe(1);
    expect(only()).toMatchObject({ version: 3, body: { content: [] } });
  });

  it("updates that page once the reader agrees, and remembers it", async () => {
    existing();
    expect(await approve(DOC)).toMatchObject({ created: false });
    expect(only().version).toBe(4);
    expect((await publish(DOC, { spaceId: null })).created).toBe(false);
    expect(fake.pages.size).toBe(1);
  });

  it("asks again when the page changed after the reader agreed", async () => {
    existing();
    const overwrite = await approvalFor(DOC);
    fake.pages.set("500", { ...only(), version: 4 });
    await expect(publish(DOC, { overwrite })).rejects.toMatchObject({ code: "page-exists" });
    expect(only().version).toBe(4);
  });

  it("does not use a yes about one page to replace another", async () => {
    await publish(DOC);
    fake.pages.set("100", { ...only(), version: 2 });
    const overwrite = await approvalFor(DOC);
    fake.pages.delete("100");
    existing();
    await expect(publish(DOC, { overwrite })).rejects.toMatchObject({ code: "page-exists" });
    expect(only().version).toBe(3);
  });

  it("does not hand a doc the page of a file that used to have its name", async () => {
    await publish(DOC);
    await rm(join(root, DOC));
    await links.move("plans/instant-refunds.md", DOC);
    expect((await links.all())[DOC]).toBeUndefined();
  });

  it("keeps the page when a doc is moved onto itself", async () => {
    await publish(DOC);
    await links.move(DOC, DOC);
    expect((await links.all())[DOC]?.pageId).toBe("100");
  });

  it("is not stopped by a page with that title in another space", async () => {
    existing();
    expect((await publish(DOC, { spaceId: "8" })).created).toBe(true);
    expect(fake.pages.get("500")?.version).toBe(3);
  });

  it("can be pointed at a page with another title, and says the page will be renamed", async () => {
    existing("Old name");
    const error: unknown = await publish(DOC, { spaceId: null, pageId: "500" }).catch((reason: unknown) => reason);
    expect(error).toMatchObject({ code: "page-exists", message: expect.stringContaining("Old name") as string });
    await approve(DOC, { spaceId: null, pageId: "500" });
    expect(only()).toMatchObject({ title: TITLE, version: 4 });
  });

  it("makes no page when the page it was pointed at is gone", async () => {
    await expect(publish(DOC, { pageId: "999", overwrite: "999@1" })).rejects.toThrow("could not find");
    expect(fake.pages.size).toBe(0);
  });

  it("never takes over the page of another doc, even when told to replace it", async () => {
    await publish(DOC);
    await writeFile(join(root, "copy.md"), `# ${TITLE}\n\nOther text.`);
    await expect(publish("copy.md", { overwrite: "100@1" })).rejects.toMatchObject({ code: "page-taken", message: expect.stringContaining(DOC) as string });
    expect(only().version).toBe(1);
  });

  it("finds its page again after the file was moved outside Galley", async () => {
    await publish(DOC);
    await rename(join(root, DOC), join(root, "moved.md"));
    await expect(publish("moved.md")).rejects.toMatchObject({ code: "page-exists" });
    expect((await approve("moved.md")).created).toBe(false);
    expect(fake.pages.size).toBe(1);
  });
});

describe("connecting", () => {
  it("only accepts Atlassian's own addresses", () => {
    expect(parseSite("acme")).toBe("acme.atlassian.net");
    expect(parseSite("https://acme.atlassian.net/wiki/spaces/ENG")).toBe("acme.atlassian.net");
    for (const site of ["evil.example", "acme.atlassian.net.evil.example", "https://evil.example/acme.atlassian.net", "http://acme.atlassian.net", ""]) {
      expect(parseSite(site), site).toBeNull();
    }
  });
});
