import { join } from "node:path";
import { beforeAll, expect, it } from "vitest";
import { addressesIn } from "../src/confluence/addresses.js";
import { type AdfNode, htmlToAdf } from "../src/confluence/adf.js";
import type { Page } from "../src/confluence/client.js";
import { convertPage, originalsForLink } from "../src/confluence/import-body.js";
import { pack, unpack, type Originals } from "../src/confluence/originals.js";
import { draftPage } from "../src/confluence/page-body.js";
import { buildDoc } from "../src/core/document.js";

const root = "/docs";
const path = "plans/local-name.md";
const site = "acme.atlassian.net";
const page: Page = {
  id: "201", title: "Plans", authorId: "creator", spaceId: "7", ownerId: null, parentId: null,
  version: 3, url: `https://${site}/wiki/spaces/ENG/pages/201/Plans`,
};
const paragraph = (text: string): AdfNode => ({ type: "paragraph", content: [{ type: "text", text }] });
const macro: AdfNode = { type: "extension", attrs: { extensionKey: "jira", extensionType: "com.atlassian.confluence.macro.core", parameters: { macroId: { value: "m1" } } } };
const link: AdfNode = { type: "paragraph", content: [{ type: "text", text: "Other", marks: [{ type: "link", attrs: { href: "/wiki/spaces/ENG/pages/300/Other" } }] }] };
const picture: AdfNode = {
  type: "mediaSingle", attrs: { layout: "center" },
  content: [{ type: "media", attrs: { id: "remote-file", collection: "contentId-201", type: "file", alt: "Chart" } }],
};

const preserve = (...content: AdfNode[]) => originalsForLink({ page, body: { type: "doc", version: 1, content } }, path, root, site);
const draft = (markdown: string, originals: Originals) => draftPage({
  doc: buildDoc(path, markdown, ""), originals, isSamePage: true, pages: new Map(), ...addressesIn(root, () => null, new Map()),
});

beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);

it("keeps the page's actual nodes and media placeholders without downloading pictures", () => {
  const nodes = [paragraph("Before"), picture, macro, paragraph("After")];
  const { originals, markdown, lost } = preserve(...nodes);
  expect(markdown).toContain("{kept:Chart}");
  expect(markdown).toContain("{kept:jira macro}");
  expect(lost).toEqual(expect.arrayContaining(["attached files", "jira macro"]));
  expect(originals.targets).toEqual({});
  const saved = pack(originals);
  const unchanged = draft(markdown, unpack(saved.id, saved.text)!);
  expect(unchanged.assets).toEqual([]);
  expect(unchanged.losses).toEqual([]);
  expect(unchanged.finish(new Map()).content).toEqual(nodes);
});

it("uses the remote text as the baseline, keeping local edits and untouched remote blocks", () => {
  const code = { type: "codeBlock", attrs: { language: "text" }, content: [{ type: "text", text: "first\r\n  second" }] };
  const { originals, markdown } = preserve(paragraph("Remote wording"), macro, code);
  const local = markdown.replace("Remote wording", "Local wording").replace("# Plans", "# Edited plans");
  const proposed = draft(local, originals);
  expect(proposed.title).toBe("Edited plans");
  expect(proposed.finish(new Map()).content).toEqual([paragraph("Local wording"), macro, code]);
});

it("records unsupported formatting and reports it when a local paragraph replaces it", () => {
  const colored = { type: "paragraph", content: [{ type: "text", text: "Wait", marks: [{ type: "textColor", attrs: { color: "#ff0000" } }] }] };
  const { originals, lost } = preserve(colored);
  expect(lost).toContain("text colours");
  const proposed = draft("# Plans\n\nProceed\n", originals);
  expect(proposed.losses.join(" ")).toContain("text colours");
  expect(proposed.finish(new Map()).content).toEqual([paragraph("Proceed")]);
});

it("flags unknown attributes that Markdown would lose and keeps them on untouched blocks", () => {
  const custom = { ...paragraph("Policy"), attrs: { customSetting: "original" } };
  const { originals, lost, markdown } = preserve(custom);
  expect(lost).toContain("some formatting");
  expect(draft(markdown, originals).finish(new Map()).content).toEqual([custom]);
  expect(draft("# Plans\n\nNew policy\n", originals).losses.join(" ")).toContain("some formatting");
});

it("names whole page-only parts missing from an older local copy for the loss review", () => {
  const { originals } = preserve(paragraph("Same text"), macro, picture);
  const proposed = draft("# Plans\n\nSame text\n", originals);
  expect(proposed.removed).toEqual(expect.arrayContaining(["jira macro", "attached files"]));
});

it("resolves relative page links on their site without guessing a local document", () => {
  const { markdown, originals } = preserve(link);
  expect(markdown).toContain(`https://${site}/wiki/spaces/ENG/pages/300/Other`);
  expect(draft(markdown, originals).finish(new Map()).content).toEqual([link]);
});

it("still imports downloaded pictures and known pages as local paths from one remote body", () => {
  const content = [picture, link];
  const imported = convertPage({
    page, body: { type: "doc", version: 1, content }, path, root, site, paths: new Map([["300", "other.md"]]),
    pictures: {
      paths: new Map([["remote-file", "assets/chart.png"]]),
      hashes: new Map([["plans/assets/chart.png", "sample-hash"]]),
      retry: true,
    },
  });
  expect(imported.markdown).toContain("![Chart](assets/chart.png)");
  expect(imported.markdown).toContain("[Other](../other.md)");
  expect(imported.originals.targets).toEqual({ [join(root, "plans/assets/chart.png")]: "picture:sample-hash", [join(root, "other.md")]: `page:${site}/300` });
  expect(imported.originals.blocks.flatMap(({ nodes }) => nodes)).toEqual(content);
  expect(imported.retryPictures).toBe(true);
});
