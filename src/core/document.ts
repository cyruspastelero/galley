import type { Dialect } from "./dialect.js";
import { confluence } from "./dialects/confluence.js";
import { google } from "./dialects/google.js";
import { preview } from "./dialects/preview.js";
import { splitFrontmatter } from "./frontmatter.js";
import { hashText, parseDoc, type ParsedDoc } from "./parse.js";
import { renderDoc } from "./render.js";
import type { CopyResult, CopyTarget, Doc, DocSummary, Note } from "./types.js";

function titleFrom(parsed: ParsedDoc, path: string): string {
  return parsed.title ?? (path.split("/").pop() ?? path).replace(/\.md$/i, "");
}

export function summarize(path: string, markdown: string, modifiedAt: string): DocSummary {
  const parsed = parseDoc(markdown);
  const status = parsed.frontmatter["status"];
  return { path, title: titleFrom(parsed, path), modifiedAt, status: typeof status === "string" ? status : null };
}

function problemNotes(parsed: ParsedDoc): Note[] {
  return parsed.problems.map((message) => ({ level: "warning", message, line: 1 }));
}

export function buildDoc(path: string, markdown: string, modifiedAt: string): Doc {
  const parsed = parseDoc(markdown);
  const rendered = renderDoc(parsed, path, preview);
  const blocks = parsed.blocks
    .map(({ key, line }, index) => ({ key, line, html: rendered.blocks[index] ?? "" }))
    .filter((block) => block.html);
  if (rendered.footnotes) {
    blocks.push({ key: `footnotes-${hashText(rendered.footnotes)}`, line: blocks.at(-1)?.line ?? 1, html: rendered.footnotes });
  }
  return {
    ...summarize(path, markdown, modifiedAt),
    markdown,
    hash: hashText(markdown),
    blocks,
    headings: rendered.headings,
    assets: rendered.assets,
    notes: [...problemNotes(parsed), ...rendered.notes],
    words: splitFrontmatter(markdown).text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0,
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
  if (target === "markdown") return { html: "", text: splitFrontmatter(markdown).text, assets: [], notes: [] };
  return buildCopyWith(path, markdown, DIALECTS[target], { dropTitle: target === "confluence" });
}

export function buildCopyWith(path: string, markdown: string, dialect: Dialect, options: { dropTitle: boolean }): CopyResult {
  const parsed = parseDoc(markdown);
  const titleNote = options.dropTitle ? leadingTitle(parsed, path) : null;
  const rendered = renderDoc(parsed, path, dialect);
  const blocks = titleNote ? rendered.blocks.slice(1) : rendered.blocks;
  return {
    html: `<meta charset="utf-8">${blocks.join("")}${rendered.footnotes}`,
    text: splitFrontmatter(markdown).text,
    assets: rendered.assets,
    notes: [...problemNotes(parsed), ...(titleNote ? [titleNote] : []), ...rendered.notes],
  };
}
