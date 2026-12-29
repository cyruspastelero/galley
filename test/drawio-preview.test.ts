import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AdfNode } from "../src/confluence/adf.js";
import type { Doc } from "../src/core/types.js";
import { type Kit, openKit, SITE } from "./mirror-kit.js";

const SOURCE = '<mxfile><diagram name="Main"><mxGraphModel><root><mxCell id="0"/></root></mxGraphModel></diagram></mxfile>';
const PICTURE = "\u0089PNG picture of ";
const p = (text: string): AdfNode => ({ type: "paragraph", content: [{ type: "text", text }] });
const drawio = (name: string): AdfNode => ({ type: "extension", attrs: { extensionType: "com.atlassian.confluence.macro.core", extensionKey: "drawio", parameters: { macroParams: { diagramName: { value: name } } } } });
const jira: AdfNode = { type: "extension", attrs: { extensionType: "com.atlassian.confluence.macro.core", extensionKey: "jira", parameters: {} } };

describe("a draw.io part in the app", () => {
  let kit: Kit;
  beforeEach(async () => void (kit = await openKit()));
  afterEach(() => kit.close());

  const bring = async (content: AdfNode[], files: Record<string, string>): Promise<void> => {
    kit.addPage("300", "Orders", "", "", content);
    kit.fake.attachments.set("300", Object.keys(files));
    for (const [name, text] of Object.entries(files)) kit.fake.contents.set(name, text);
    expect((await kit.ask("POST", "/api/confluence/import", { page: `https://${SITE}/wiki/spaces/7/pages/300` })).status).toBe(200);
  };
  const open = async (path = "orders.md") => (await kit.ask<Doc>("GET", `/api/doc?path=${path}`)).body;
  const html = async (path?: string): Promise<string> => (await open(path)).blocks.map((block) => block.html).join("\n");
  const picturesIn = (text: string) => [...text.matchAll(/<img src="([^"]+)" alt="([^"]*)"/g)].map(([, src, alt]) => ({ src: src!, alt }));

  it("shows its picture and name, from the files in the folder, and leaves the text alone", async () => {
    await bring([p("intro"), drawio("Order flow")], { "Order flow": SOURCE, "Order flow.png": PICTURE });
    const [picture] = picturesIn(await html());
    expect(picture).toEqual({ src: expect.stringMatching(/^\/files\/assets\/order-flow-[\w-]+\.png$/), alt: "draw.io diagram: Order flow" });
    expect((await kit.ask("GET", "/api/doc?path=orders.md")).body).toMatchObject({ markdown: expect.stringContaining("{kept:drawio macro}") });
    expect(await html()).toContain("Edited in Confluence");
    expect(await html()).not.toContain("Shown in Confluence");
  });

  it("shows the original diagram beside a personal mirror without adding the import to a push", async () => {
    await kit.start();
    await bring([drawio("Order flow")], { "Order flow": SOURCE, "Order flow.png": PICTURE });
    expect(picturesIn(await html()).map(({ alt }) => alt)).toEqual(["draw.io diagram: Order flow"]);
    expect((await kit.plan()).steps).toEqual([]);
  });

  it("gives each diagram its own picture, also after one above it was removed or a doc was saved", async () => {
    await bring([drawio("First"), jira, drawio("Second"), drawio("First")], { First: SOURCE, "First.png": PICTURE, Second: SOURCE, "Second.png": PICTURE });
    expect(picturesIn(await html()).map(({ alt }) => alt)).toEqual(["First", "Second", "First"].map((name) => `draw.io diagram: ${name}`));
    const { markdown, hash } = await open();
    const saved = await kit.ask<Doc>("PUT", "/api/doc", { path: "orders.md", markdown: markdown.replace("{kept:drawio macro}\n", "text\n"), baseHash: hash });
    expect(picturesIn(saved.body.blocks.map((block) => block.html).join("")).map(({ alt }) => alt)).toEqual(["draw.io diagram: Second", "draw.io diagram: First"]);
  });

  it("keeps the grey box when there is no picture, or its file is gone", async () => {
    await bring([drawio("Bare"), drawio("Order flow")], { Bare: SOURCE, "Order flow": SOURCE, "Order flow.png": PICTURE });
    const text = await html();
    expect(picturesIn(text)).toHaveLength(1);
    expect(text).toContain('<div class="macro kept">Drawio macro<small>Shown in Confluence</small></div>');
    await rm(join(kit.root, decodeURIComponent(picturesIn(text)[0]!.src.replace("/files/", ""))));
    expect(picturesIn(await html())).toEqual([]);
  });

  it("escapes a name that looks like a tag", async () => {
    await bring([drawio('<img src=x onerror="alert(1)">')], { '<img src=x onerror="alert(1)">': SOURCE, '<img src=x onerror="alert(1)">.png': PICTURE });
    const text = await html();
    expect(text).not.toContain("<img src=x");
    expect(picturesIn(text)).toHaveLength(1);
  });

  it("shows it in a synced space too", async () => {
    kit.addPage("204", "Old notes", "", "200", [drawio("Order flow")]);
    kit.fake.attachments.set("204", ["Order flow", "Order flow.png"]);
    kit.fake.contents.set("Order flow", SOURCE).set("Order flow.png", PICTURE);
    await kit.start();
    const path = (await kit.docs()).find((name) => name.includes("old-notes"))!;
    expect(picturesIn(await html(path))[0]?.src).toMatch(/^\/files\/confluence\/.*\.png$/);
  });
});
