import type { Dialect } from "./dialect.js";
import { confluence } from "./dialects/confluence.js";
import { google } from "./dialects/google.js";
import { preview } from "./dialects/preview.js";
import { fingerprints } from "./fingerprint.js";
import { withoutFrontmatter } from "./frontmatter.js";
import { hashText, parseDoc, type ParsedDoc, plainDoc } from "./parse.js";
import { renderDoc } from "./render.js";
import { leftoverNote } from "./templates.js";
import { withinLimit } from "./time-limit.js";
import type { Asset, Block, CopyResult, CopyTarget, Doc, DocSummary, Note } from "./types.js";

/** When a doc took too long, by its hash. It is tried again later, because the computer may only have been busy. */
const tooSlow = new Map<string, number>();
const RETRY_AFTER_MS = 10 * 60_000;

/** One small file can be written to take minutes. The app and every other doc must keep working. */
function parsed<T>(markdown: string, use: (doc: ParsedDoc) => T): T {
  const hash = hashText(markdown);
  const timedOutAt = tooSlow.get(hash);
  if (timedOutAt === undefined || Date.now() - timedOutAt >= RETRY_AFTER_MS) {
    const result = withinLimit(() => use(parseDoc(markdown)));
    if (result) {
      if (timedOutAt !== undefined) tooSlow.delete(hash);
      return result.value;
    }
    tooSlow.set(hash, Date.now());
  }
  return use(plainDoc(markdown, "This doc takes too long to format, so it is shown as plain text."));
}

function titleFrom(parsed: Pick<ParsedDoc, "title">, path: string): string {
  return parsed.title ?? (path.split("/").pop() ?? path).replace(/\.md$/i, "");
}

/** What a text says about itself, by its hash. The library asks for every doc each time one of them changes. */
const known = new Map<string, Pick<ParsedDoc, "title"> & Pick<DocSummary, "status">>();
const MOST_KNOWN = 5_000;

export function summarize(path: string, markdown: string, modifiedAt: string): DocSummary {
  const hash = hashText(markdown);
  const found = known.get(hash) ?? parsed(markdown, (doc) => ({ title: doc.title, status: summaryOf(doc, path, modifiedAt).status }));
  if (!tooSlow.has(hash)) {
    if (known.size >= MOST_KNOWN) known.clear();
    known.set(hash, found);
  }
  return { path, title: titleFrom(found, path), modifiedAt, status: found.status };
}

function summaryOf(parsed: ParsedDoc, path: string, modifiedAt: string): DocSummary {
  const status = parsed.frontmatter["status"];
  return { path, title: titleFrom(parsed, path), modifiedAt, status: typeof status === "string" ? status : null };
}

function problemNotes(parsed: ParsedDoc): Note[] {
  return parsed.problems.map((message) => ({ level: "warning", message, line: 1 }));
}

function leftovers(markdown: string): Note[] {
  const note = leftoverNote(markdown);
  return note ? [note] : [];
}

export function buildDoc(path: string, markdown: string, modifiedAt: string): Doc {
  return parsed(markdown, (doc) => docFrom(doc, path, markdown, modifiedAt));
}

function docFrom(parsed: ParsedDoc, path: string, markdown: string, modifiedAt: string): Doc {
  const rendered = renderDoc(parsed, path, preview);
  const summary = summaryOf(parsed, path, modifiedAt);
  const blocks: Block[] = parsed.blocks
    .map(({ key, line, end }, index) => {
      const html = rendered.blocks[index] ?? "";
      const targets = rendered.blockTargets[index];
      // The plain-text fallback represents the whole file, including blanked-out metadata.
      const range = parsed.isFormatted ? { line, end } : { line };
      return targets?.length ? { key: `${key}-${hashText(JSON.stringify(targets))}`, ...range, html, targets } : { key, ...range, html };
    })
    .filter((block) => block.html);
  if (summary.status !== null) {
    blocks.unshift({ key: `status-${hashText(summary.status)}`, line: 1, html: preview.status("neutral", summary.status) });
  }
  if (rendered.footnotes) {
    blocks.push({ key: `footnotes-${hashText(rendered.footnotes)}`, line: blocks.at(-1)?.line ?? 1, html: rendered.footnotes });
  }
  return {
    ...summary,
    markdown,
    hash: hashText(markdown),
    blocks,
    headings: rendered.headings,
    assets: rendered.assets,
    notes: [...problemNotes(parsed), ...leftovers(markdown), ...rendered.notes],
    words: withoutFrontmatter(markdown).match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0,
  };
}

const DIALECTS: Record<Exclude<CopyTarget, "markdown">, Dialect> = { confluence, google };

/** Confluence keeps the title in its own field, so a leading H1 would show up twice. */
function leadingTitle(parsed: ParsedDoc, path: string): Note | null {
  const first = parsed.blocks[0];
  if (first?.node.type !== "heading" || first.node.depth !== 1) return null;
  return {
    level: "info",
    message: `The first heading is left out because Confluence has its own title field. Title: ${titleFrom(parsed, path)}`,
    line: first.line,
  };
}

export function buildCopy(path: string, markdown: string, target: CopyTarget): CopyResult {
  if (target === "markdown") return { html: "", text: withoutFrontmatter(markdown), isFormatted: true, assets: [], notes: [] };
  return buildCopyWith(path, markdown, DIALECTS[target], { dropTitle: target === "confluence" });
}

export function buildCopyWith(path: string, markdown: string, dialect: Dialect, options: { dropTitle: boolean }): CopyResult {
  return parsed(markdown, (doc) => copyFrom(doc, path, markdown, dialect, options));
}

function copyFrom(parsed: ParsedDoc, path: string, markdown: string, dialect: Dialect, options: { dropTitle: boolean }): CopyResult {
  const titleNote = options.dropTitle ? leadingTitle(parsed, path) : null;
  const rendered = renderDoc(parsed, path, dialect);
  const blocks = titleNote ? rendered.blocks.slice(1) : rendered.blocks;
  return {
    html: `<meta charset="utf-8">${blocks.join("")}${rendered.footnotes}`,
    text: withoutFrontmatter(markdown),
    isFormatted: parsed.isFormatted,
    assets: rendered.assets,
    notes: [...problemNotes(parsed), ...(titleNote ? [titleNote] : []), ...leftovers(markdown), ...rendered.notes],
  };
}

/** One block as it goes to the page. */
export interface PageBlock {
  html: string;
  /** Stays the same for as long as the block says the same. */
  print: string;
  source: string;
  /** First and last line in the file, after any frontmatter. */
  line: number;
  end: number;
  notes: Note[];
}
export interface PageBlocks {
  blocks: PageBlock[];
  isFormatted: boolean;
  assets: Asset[];
  /** Notes about the doc as a whole. */
  notes: Note[];
  /** The heading that became the title of the page. */
  titleSource: string;
  /** What the file has that no block shows: frontmatter, comments and link definitions. */
  hidden: string;
}

/** The blocks of a page body, without the heading that becomes its title. */
export function buildPageBlocks(path: string, markdown: string, dialect: Dialect, address: (path: string) => string): PageBlocks {
  return parsed(markdown, (doc) => {
    const rendered = renderDoc(doc, path, dialect);
    const prints = fingerprints(doc, path, address);
    const skipped = leadingTitle(doc, path) ? 1 : 0;
    const shown = doc.blocks
      .map(({ source, line, end }, index) => ({ html: rendered.blocks[index] ?? "", print: prints.blocks[index] ?? "", source, line, end, notes: rendered.blockNotes[index] ?? [] }))
      .slice(skipped)
      .filter(({ html }) => html);
    const last = doc.blocks.at(-1)?.end ?? 1;
    const footnotes = { html: rendered.footnotes, print: prints.footnotes, source: "", line: last, end: last, notes: rendered.blockNotes.at(-1) ?? [] };
    const titleSource = skipped ? (doc.blocks[0]?.source ?? "") : "";
    return {
      blocks: rendered.footnotes ? [...shown, footnotes] : shown,
      isFormatted: doc.isFormatted,
      assets: rendered.assets,
      notes: problemNotes(doc),
      titleSource,
      hidden: without(markdown, [titleSource, ...shown.map(({ source }) => source)]),
    };
  });
}

function without(markdown: string, parts: string[]): string {
  let rest = "";
  let from = 0;
  for (const part of parts) {
    const start = markdown.indexOf(part, from);
    if (start === -1) return markdown;
    rest += markdown.slice(from, start);
    from = start + part.length;
  }
  return rest + markdown.slice(from);
}
