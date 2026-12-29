import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type AdfNode, htmlToAdf } from "../src/confluence/adf.js";
import { ConfluenceClient } from "../src/confluence/client.js";
import { Importer } from "../src/confluence/import.js";
import { PageLinks } from "../src/confluence/links.js";
import { type PublishError, Publisher } from "../src/confluence/publish.js";
import { Pusher } from "../src/confluence/push.js";
import { buildDoc } from "../src/core/document.js";
import { DocStore } from "../src/server/store.js";
import { startFakeConfluence } from "./fake-confluence.js";

const SITE = "acme.atlassian.net";
const FILE = "page.md";
const OPTIONS = { spaceId: null, canDraw: true };
let root: string;
let fake: Awaited<ReturnType<typeof startFakeConfluence>>;
let client: ConfluenceClient;
let store: DocStore;
let links: PageLinks;
let publisher: Publisher;
let pusher: Pusher;

beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "galley-family-"));
  fake = await startFakeConfluence();
  client = new ConfluenceClient({ site: SITE, email: "sam@example.com", token: "secret-token" }, fake.url, undefined, ({ hostname }) => hostname === "localhost");
  store = await DocStore.open(root);
  links = new PageLinks(store.root);
  publisher = new Publisher(client, await client.me(), SITE, store, links);
  pusher = new Pusher(client, SITE, store, links, publisher);
});
afterEach(async () => {
  await fake.close();
  await rm(root, { recursive: true });
});

const text = (value: string, color = ""): AdfNode => ({ type: "text", text: value, ...(color ? { marks: [{ type: "textColor", attrs: { color } }] } : {}) });
const p = (...content: (AdfNode | string)[]): AdfNode => ({ type: "paragraph", content: content.map((item) => (typeof item === "string" ? text(item) : item)) });
const macro = (key: string): AdfNode => ({ type: "extension", attrs: { extensionKey: key, extensionType: "com.atlassian.confluence.macro.core", localId: key, parameters: {} } });
const KEPT = "{kept:jira macro}";

const bring = async (...content: AdfNode[]): Promise<void> => {
  fake.pages.set("200", { id: "200", title: "Page", spaceId: "7", version: 3, body: { type: "doc", version: 1, content } });
  await new Importer(client, SITE, store, links).run("200", { folder: "", children: false });
};
const read = () => readFile(join(root, FILE), "utf8");
const write = (markdown: string, path = FILE) => writeFile(join(root, path), markdown);
const publish = (path = FILE, overwrite: string | null = null) =>
  publisher.publish({ path, spaceId: "7", parentId: null, pageId: null, pictures: new Map(), overwrite, baseHash: null });
const refusal = (path = FILE): Promise<PublishError> => publish(path).then(() => Promise.reject(new Error("It did not ask.")), (error: unknown) => error as PublishError);
const plan = async () => (await pusher.plan(OPTIONS)).steps;

/** Both ways up must stop and name the part, and the page must stay as it is. */
async function expectAsks(name: string): Promise<void> {
  const writes = () => fake.requests.filter(({ method }) => method !== "GET").length;
  const before = writes();
  expect(await plan()).toMatchObject([{ action: "blocked", detail: expect.stringContaining(name) as string }]);
  expect(await refusal()).toMatchObject({ code: "would-lose-content", message: expect.stringContaining(name) as string });
  expect(writes()).toBe(before);
}

describe("a macro whose line was moved and changed", () => {
  it.each([
    ["into a list", `- ${KEPT}`],
    ["into a sentence", `See the list: ${KEPT}`],
    ["into a table", `| a |\n|---|\n| ${KEPT} |`],
    ["into a heading", `## ${KEPT}`],
    ["into a quote", `> ${KEPT}`],
    ["into a panel", `> [!NOTE]\n> ${KEPT}`],
    ["into an expand", `<details><summary>More</summary>\n\n${KEPT}\n\n</details>`],
    ["into columns", `{columns}\n\n${KEPT}\n\n{column}\n\nx\n\n{/columns}`],
    ["into code", `\`${KEPT}\``],
    ["into a code block", `\`\`\`\n${KEPT}\n\`\`\``],
    ["into a comment", `<!-- ${KEPT} -->`],
    ["into a footnote", `Note.[^1]\n\n[^1]: ${KEPT}`],
    ["under another name", "{kept:jira list}"],
    ["without its braces", "jira macro"],
    ["with a typing mistake", "{kept jira macro}"],
    ["twice in one paragraph", `${KEPT} ${KEPT}`],
    ["into bold", `**${KEPT}**`],
  ])("%s", async (_name, line) => {
    await bring(macro("jira"), p("alpha one"), p("beta two"), p("gamma three"));
    await write(`# Page\n\nalpha one\n\nbeta two\n\ngamma three\n\n${line}\n`);
    await expectAsks("jira macro");
  });

  it("onto the end of another paragraph", async () => {
    await bring(macro("jira"), p("alpha one"), p("beta two"), p("gamma three"));
    await write(`# Page\n\nalpha one\n\nbeta two\n\ngamma three\n${KEPT}\n`);
    await expectAsks("jira macro");
  });

  it("into the title", async () => {
    await bring(macro("jira"), p("alpha one"));
    await write(`# Page ${KEPT}\n\nalpha one\n`);
    await expectAsks("jira macro");
  });

  it("into the settings at the top", async () => {
    await bring(macro("jira"), p("alpha one"));
    await write(`---\nnote: "${KEPT}"\n---\n\n# Page\n\nalpha one\n`);
    await expectAsks("jira macro");
  });
});

describe("other parts only the page has", () => {
  it.each([
    ["a macro in a panel whose words changed and that moved", { type: "panel", attrs: { panelType: "info" }, content: [p("Release dates"), macro("jira")] }, "> [!NOTE]\n> Shipping\n>\n> - x", "jira macro"],
    ["a macro in a column", { type: "layoutSection", content: [["left", macro("jira")], ["right", p("x")]].map(([value, node]) => ({ type: "layoutColumn", attrs: { width: 50 }, content: [p(value as string), node as AdfNode] })) }, "{columns}\n\nother\n\n{column}\n\nwords\n\n{/columns}", "jira macro"],
    ["a coloured line rewritten in other words", p(text("Careful", "#ff0000")), "Watch out", "text colours"],
    ["a coloured line in a language without spaces", p(text("注意してください", "#ff0000")), "注意しよう", "text colours"],
    ["a custom emoji replaced by another one", p({ type: "emoji", attrs: { shortName: ":parrot:", id: "x" } }), "🦜", "custom emoji"],
  ] as [string, AdfNode, string, string][])("%s", async (_name, node, line, lost) => {
    await bring(node, p("alpha one"), p("beta two"));
    await write(`# Page\n\nalpha one\n\nbeta two\n\n${line}\n`);
    await expectAsks(lost);
  });

  it("coloured text joined with, or split from, the paragraph beside it", async () => {
    await bring(p("alpha one"), p(text("red words here", "#ff0000")), p("beta two"));
    await write("# Page\n\nalpha one red words here\n\nbeta two\n");
    await expectAsks("text colours");
    await write("# Page\n\nalpha one\n\nred words\n\nhere beta two\n");
    await expectAsks("text colours");
  });

  it("a coloured line whose place was taken by something closer to another deleted line", async () => {
    await bring(p("alpha one"), p(text("red apples grow", "#ff0000")), p("beta two"), p("apples grow on tall trees"));
    await write("# Page\n\nalpha one\n\napples grow on tall\n\nbeta two\n");
    await expectAsks("text colours");
  });

  it("a macro removed while its name went into a paragraph that was edited", async () => {
    await bring(macro("jira"), p("alpha one"), p("beta two and three"));
    await write("# Page\n\nalpha one\n\nbeta two and three, jira\n");
    await expectAsks("jira macro");
  });
});

describe("a part that does not show in the doc", () => {
  const blank: AdfNode = p({ type: "text", text: " ", marks: [{ type: "annotation", attrs: { id: "c", annotationType: "inlineComment" } }] });

  it.each([
    ["changed", "# Page\n\nother words\n\nnew things\n"],
    ["deleted", "# Page\n\ngamma three\n"],
  ])("is named when the blocks around it are %s", async (_name, markdown) => {
    await bring(p("alpha one"), blank, p("beta two"), p("gamma three"));
    await write(markdown);
    await expectAsks("inline comments");
  });
});

describe("deleting a part on purpose", () => {
  it.each([
    ["by itself", "# Page\n\nalpha one\n\nbeta two and three\n"],
    ["together with an edit somewhere else", "# Page\n\nalpha one\n\nbeta two and four\n"],
  ])("does not ask when it is deleted %s", async (_name, markdown) => {
    await bring(macro("jira"), p("alpha one"), p("beta two and three"));
    await write(markdown);
    expect(await plan()).toMatchObject([{ action: "update" }]);
    await publish();
    expect(JSON.stringify(fake.pages.get("200")?.body)).not.toContain("jira");
  });
});

describe("a warning comes before the page is written, never only after", () => {
  it("for a placeholder that stands for nothing on this page", async () => {
    await bring(p("alpha one"));
    await write(`# Page\n\nalpha one, ${KEPT}\n`);
    await expectAsks("jira macro");
    await publish(FILE, (await refusal()).approval);
    expect(fake.pages.get("200")?.version).toBe(4);
  });

  it("for a second one typed inside a sentence, while the first stays", async () => {
    await bring(macro("jira"), p("alpha one"));
    await write(`# Page\n\n${KEPT}\n\nalpha one, ${KEPT}\n`);
    await expectAsks("jira macro");
  });

  it("for a new page", async () => {
    await write(`# New\n\n${KEPT}\n`, "new.md");
    const error = await refusal("new.md");
    expect(error).toMatchObject({ code: "would-lose-content", url: "", message: expect.stringContaining("jira macro") as string });
    expect((await pusher.plan({ ...OPTIONS, spaceId: "7" })).steps).toMatchObject([{ action: "blocked", detail: expect.stringContaining("jira macro") as string }]);
    expect(fake.pages.size).toBe(0);
    expect(await publish("new.md", error.approval)).toMatchObject({ created: true });
  });

  it("for a page that was deleted and is made again without its comments", async () => {
    await bring(p({ type: "text", text: "alpha", marks: [{ type: "annotation", attrs: { id: "c", annotationType: "inlineComment" } }] }));
    fake.pages.clear();
    expect(await refusal()).toMatchObject({ code: "would-lose-content", message: expect.stringContaining("inline comments") as string });
    expect(fake.pages.size).toBe(0);
  });

  it("for a page with the same title, along with the question about that page", async () => {
    fake.pages.set("300", { id: "300", title: "New", spaceId: "7", version: 1, body: { type: "doc", version: 1, content: [] } });
    await write(`# New\n\n${KEPT}\n`, "new.md");
    const error = await refusal("new.md");
    expect(error).toMatchObject({ code: "page-exists", message: expect.stringContaining("jira macro") as string });
    expect(await publish("new.md", error.approval)).toMatchObject({ created: false });
  });

  it("for a picture on the page that cannot be sent again", async () => {
    fake.attachments.set("200", ["a.png"]);
    await bring(p("alpha"), { type: "mediaSingle", content: [{ type: "media", attrs: { type: "file", id: "file-a.png", collection: "c" } }] });
    await write((await read()).replace(/!\[.*\)/, "![Chart](gone.png)"));
    expect(await refusal()).toMatchObject({ code: "would-lose-content", message: expect.stringContaining("Image 1") as string });
    expect(fake.pages.get("200")?.version).toBe(3);
  });

  it("and leaves the page alone when Confluence did not take a picture", async () => {
    await writeFile(join(root, "a.png"), "bytes");
    await bring(p("alpha"));
    await write("# Page\n\n![A](a.png)\n");
    fake.hooks.push({ method: "GET", path: /attachments$/, change: () => void fake.attachments.delete("200") });
    await expect(publish()).rejects.toThrow("a.png");
    expect(fake.pages.get("200")?.version).toBe(3);
  });
});

describe("the approval of a plan", () => {
  it("ends when somebody moves a page in Confluence after it", async () => {
    await bring(p("alpha"));
    await write("# Page\n\nbeta\n");
    const { approval } = await pusher.plan(OPTIONS);
    fake.pages.set("200", { ...fake.pages.get("200")!, parentId: "999" });
    await expect(pusher.apply(approval, OPTIONS)).rejects.toMatchObject({ code: "plan-changed" });
  });

  it("ends when a picture it would send is replaced", async () => {
    await writeFile(join(root, "a.png"), "one");
    await bring(p("alpha"));
    await write("# Page\n\n![A](a.png)\n");
    const { approval } = await pusher.plan(OPTIONS);
    await writeFile(join(root, "a.png"), "two");
    await expect(pusher.apply(approval, OPTIONS)).rejects.toMatchObject({ code: "plan-changed" });
    expect(fake.attachments.get("200") ?? []).toEqual([]);
  });
});

/** Blocks of the file, and which parts of the page are in each. */
interface Chunk {
  text: string;
  holds: Set<string>;
}

it("never drops a part of the page without naming it, whatever is edited", async () => {
  const parts: Record<string, { node: AdfNode; name: string }> = {
    jira: { node: macro("jira"), name: "jira macro" },
    chart: { node: macro("chart"), name: "chart macro" },
    red: { node: p(text("crimson harbour lanterns", "#ff0000")), name: "crimson" },
    blue: { node: p("sky ", text("cobalt", "#0000ff"), " meadow"), name: "cobalt" },
    panel: { node: { type: "panel", attrs: { panelType: "info" }, content: [p("walnut bridge"), macro("gantt")] }, name: "gantt macro" },
    inline: { node: p("velvet ", { type: "inlineExtension", attrs: { extensionKey: "poll", extensionType: "x", parameters: {} } }, " thunder"), name: "poll macro" },
  };
  const plain = ["the first plain words", "another line of text", "some closing remarks"].map((value) => p(value));
  const names = Object.keys(parts);
  const order = [plain[0]!, parts["jira"]!.node, parts["red"]!.node, plain[1]!, parts["blue"]!.node, parts["panel"]!.node, parts["chart"]!.node, parts["inline"]!.node, plain[2]!];
  await bring(...order);
  const [title = "", ...texts] = (await read()).trim().split("\n\n");
  const link = (await links.all())[FILE]!;
  const page = (await client.page("200"))!;

  let seed = 20_261_229;
  const pick = (count: number): number => (seed = (seed * 48_271) % 2_147_483_647) % count;
  const wraps: ((value: string) => string)[] = [
    (value) => `- ${value.replaceAll("\n", "\n  ")}`,
    (value) => value.split("\n").map((line) => `> ${line}`).join("\n"),
    (value) => `\`\`\`\n${value}\n\`\`\``,
    (value) => `## ${value.replaceAll("\n", " ")}`,
    (value) => `| a |\n|---|\n| ${value.replaceAll("\n", " ")} |`,
    (value) => `<details><summary>More</summary>\n\n${value}\n\n</details>`,
    (value) => `<!-- ${value} -->`,
    (value) => `Also: ${value.replaceAll("\n", " ")}`,
    (value) => value.replaceAll(/[{}]/g, ""),
    (value) => value.replace("kept:", "kept:my "),
    (value) => value.replace(/\w+/, "other"),
    (value) => `${value.replaceAll("\n", " ")} and more`,
  ];
  const edits: ((chunks: Chunk[], at: number) => void)[] = [
    (chunks, at) => void chunks.splice(at, 1),
    (chunks, at) => void chunks.splice(pick(chunks.length), 0, ...chunks.splice(at, 1)),
    (chunks, at) => void (chunks[at] = { ...chunks[at]!, text: wraps[pick(wraps.length)]!(chunks[at]!.text) }),
    (chunks, at) => void (chunks[at] = { ...chunks[at]!, text: wraps[pick(wraps.length)]!(chunks[at]!.text) }),
    (chunks, at) => void chunks.splice(pick(chunks.length + 1), 0, { ...chunks[at]! }),
    (chunks) => void chunks.splice(pick(chunks.length + 1), 0, { text: "brand new sentence", holds: new Set() }),
    (chunks, at) => {
      const [first, second] = chunks.splice(at, 2);
      chunks.splice(at, 0, { text: [first!.text, second?.text].filter(Boolean).join("\n"), holds: new Set([...first!.holds, ...(second?.holds ?? [])]) });
    },
    (chunks, at) => {
      const { text: value, holds } = chunks[at]!;
      const middle = value.indexOf(" ", value.length / 2);
      if (middle > 0) chunks.splice(at, 1, { text: value.slice(0, middle), holds }, { text: value.slice(middle + 1), holds });
    },
  ];

  let asked = 0;
  for (let run = 0; run < 1500; run += 1) {
    const chunks = texts.map((value): Chunk => ({ text: value, holds: new Set() }));
    chunks.forEach((chunk, index) => names.filter((name) => parts[name]!.node === order[index]).forEach((name) => chunk.holds.add(name)));
    for (let count = pick(4) + 1; count > 0 && chunks.length; count -= 1) edits[pick(edits.length)]!(chunks, pick(chunks.length));
    const markdown = [title, ...chunks.map((chunk) => chunk.text)].join("\n\n");
    const draft = await publisher.draft(buildDoc(FILE, markdown, ""), link, page);
    const result = draft.finish(new Map()).content.map((node) => JSON.stringify(node));
    if (draft.losses.length) asked += 1;
    for (const name of names) {
      const { node, name: words } = parts[name]!;
      const isDeleted = !chunks.some(({ holds }) => holds.has(name));
      const isKept = result.includes(JSON.stringify(node));
      if (!isKept && !isDeleted) expect(draft.losses.join("\n"), `${name} vanished from:\n${markdown}`).toContain(words);
    }
  }
  expect(asked).toBeGreaterThan(300);
}, 300_000);
