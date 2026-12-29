import type { AdfNode } from "./adf.js";

export interface MarkdownTargets {
  /** Path from the doc to a picture that was downloaded, or null. */
  picture(fileId: string): string | null;
  /** Where a link should lead from this doc: a file for an imported page, otherwise the address itself. */
  link(href: string): string;
}
export interface Converted {
  markdown: string;
  /** What Markdown could not hold, in words for the reader. */
  lost: string[];
}

const PANELS: Record<string, string> = { info: "NOTE", success: "TIP", note: "IMPORTANT", warning: "WARNING", error: "CAUTION" };
const STATUS_COLOURS = new Set(["neutral", "purple", "blue", "red", "yellow", "green"]);
const LISTS = new Set(["bulletList", "orderedList", "taskList"]);
/** Outermost first. */
const MARKS: Record<string, [string, string]> = {
  strong: ["**", "**"],
  em: ["*", "*"],
  strike: ["~~", "~~"],
  underline: ["<u>", "</u>"],
};
const MARK_ORDER = ["link", ...Object.keys(MARKS), "subsup"];
const LOST_MARKS: Record<string, string> = {
  annotation: "inline comments",
  textColor: "text colours",
  backgroundColor: "highlights",
  alignment: "text alignment",
  indentation: "indentation",
  breakout: "wide blocks",
  border: "picture borders",
};

/** Where a block of the page is in the Markdown. Null for one that does not show there. */
export interface ConvertedBlock {
  lines: { first: number; last: number } | null;
  lost: string[];
}

export function adfToMarkdown(title: string, content: AdfNode[], targets: MarkdownTargets): Converted & { blocks: ConvertedBlock[] } {
  const writer = new Writer(targets);
  let markdown = `${titleLine(title)}\n`;
  let line = 2;
  const blocks = writer.page(unifyLines(content)).map(({ gap, text, lost }): ConvertedBlock => {
    if (!text) return { lines: null, lost };
    markdown += `${gap ? gap.slice(1) : "\n"}${text}\n`;
    const first = line + (gap ? countLines(gap) - 1 : 1);
    line = first + countLines(text) + 1;
    return { lines: text.trim() ? { first, last: line - 1 } : null, lost };
  });
  return { markdown, lost: [...new Set(blocks.flatMap(({ lost }) => lost))], blocks };
}

export function titleLine(title: string): string {
  return `# ${escapeHeading(escapeText(title.replace(/\s+/g, " ")))}`;
}

function countLines(text: string): number {
  return text.split("\n").length - 1;
}

/** Markdown also ends a line at a carriage return, so one hidden in a page could break out of the block it is in. */
export function unifyLines<T>(value: T): T {
  if (typeof value === "string") return value.replace(/\r\n?/g, "\n") as T;
  if (Array.isArray(value)) return value.map(unifyLines) as T;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, unifyLines(item as unknown)])) as T;
}

function escapeText(value: string): string {
  return (
    value
      .replace(/[\\`*_[\]<>~|&!]/g, "\\$&")
      // Galley reads {status:…}, {toc} and the like after Markdown has removed backslashes. An empty comment keeps them apart.
      .replace(/\{(?=(status|date|kept):|(toc|children|\/?columns|column)\})/gi, "{<!-- -->")
  );
}

/** Markdown drops a "#" that ends a heading. */
function escapeHeading(line: string): string {
  return line.endsWith("#") ? `${line.slice(0, -1)}\\#` : line;
}

/** Splits off the spaces at both ends, where Markdown does not allow a mark to open or close. */
export function splitEnds(text: string): [string, string, string] {
  const middle = text.trim();
  if (!middle) return [text, "", ""];
  const start = text.length - text.trimStart().length;
  return [text.slice(0, start), middle, text.slice(start + middle.length)];
}

/** Text that would start a heading, list or rule if it opened a line. */
function escapeStart(line: string): string {
  return line.replace(/^(\s*)(#{1,6}(?=\s|$)|[-+](?=\s|$|-))/, "$1\\$2").replace(/^(\s*\d+)([.)])(?=\s|$)/, "$1\\$2");
}

function fence(source: string, mark: string, least: number): string {
  const longest = Math.max(0, ...[...source.matchAll(/`+/g)].map(([run]) => run.length));
  return mark.repeat(Math.max(least, longest + 1));
}

function indent(text: string, by: string): string {
  return text.split("\n").map((line, index) => (index === 0 || !line ? line : by + line)).join("\n");
}

function quote(text: string): string {
  return text.split("\n").map((line) => (line ? `> ${line}` : ">")).join("\n");
}

/** Page addresses end in the title: /pages/123/Refund+plan. */
function decodeTitle(url: string): string {
  try {
    return decodeURIComponent((new URL(url).pathname.split("/").pop() ?? "").replaceAll("+", " ")) || url;
  } catch {
    return url;
  }
}

/** What Markdown cannot show, in words for the reader. Never Atlassian's own names for them. */
const PARTS: Record<string, string> = {
  embedCard: "an embedded page",
  blockCard: "a live list of links",
  placeholder: "a template hint",
  syncBlock: "a synced block",
  bodiedSyncBlock: "a synced block",
  mediaInline: "an attached file",
  image: "a picture",
};
const UNKNOWN_PART = "a part Galley does not know";
const MACRO_NAMES: Record<string, string> = {
  details: "page properties",
  detailssummary: "page properties report",
  contentbylabel: "content by label",
  "excerpt-include": "included excerpt",
  include: "included page",
  "tasks-report-macro": "task report",
};

/** Apps give their macros a title. Their keys are long codes that end in a name. */
export function macroName(attrs: Record<string, unknown>): string {
  const { extensionTitle } = (attrs["parameters"] ?? {}) as { extensionTitle?: unknown };
  const key = String(attrs["extensionKey"] ?? "unnamed");
  const name = typeof extensionTitle === "string" && extensionTitle.trim() ? extensionTitle : (MACRO_NAMES[key] ?? key.split("/").at(-1) ?? "");
  return `${plainName(name) || "unnamed"} macro`;
}

/** Fit for `{kept:…}`: nothing that would end it, start a link or break a table. */
function plainName(value: string): string {
  return value.replace(/[{}<>|`:@]/g, " ").replace(/www\./gi, "www ").replace(/\s+/g, " ").trim().slice(0, 60).trim();
}

const CORE_MACROS = "com.atlassian.confluence.macro.core";
const MACROS: Record<string, string> = { toc: "table of contents", children: "child page list" };

/** What somebody chose for a macro. Confluence adds the rest itself. */
export function macroSettings(attrs: Record<string, unknown>): Record<string, unknown> {
  const { macroParams } = (attrs["parameters"] ?? {}) as { macroParams?: Record<string, unknown> };
  return macroParams ?? {};
}

const RULES: Record<string, string> = { end: "---:", center: ":---:" };

function alignmentOf({ content = [] }: AdfNode): string {
  const [first = "", ...others] = content.map(({ marks }) => String(marks?.find(({ type }) => type === "alignment")?.attrs?.["align"] ?? ""));
  return others.every((other) => other === first) ? first : "";
}

function withoutAlignment(node: AdfNode): AdfNode {
  const marks = node.marks?.filter(({ type }) => type !== "alignment");
  return marks?.length ? { ...node, marks } : { type: node.type, ...(node.attrs ? { attrs: node.attrs } : {}), ...(node.content ? { content: node.content } : {}) };
}

/** Markdown aligns whole columns, so only a column whose cells all agree can keep its alignment. */
function columnAlignments(rows: AdfNode[]): { columns: string[]; kept: ReadonlySet<AdfNode> } {
  const cells = rows.map(({ content = [] }) => content);
  const width = Math.max(0, ...cells.map((row) => row.length));
  const columns = Array.from({ length: width }, (_, column) => {
    const [first = "", ...others] = cells.map((row) => (row[column] ? alignmentOf(row[column]) : ""));
    return others.every((other) => other === first) ? first : "";
  });
  return { columns, kept: new Set(cells.flatMap((row) => row.filter((_, column) => columns[column]))) };
}

/** Two lists in a row would join into one. */
function gapBetween(previous: string, next: string): string {
  return LISTS.has(next) && LISTS.has(previous) ? "\n\n<!-- -->\n\n" : "\n\n";
}

class Writer {
  readonly lost = new Set<string>();
  private isInTable = false;
  private keepsAlignment: (cell: AdfNode) => boolean = () => false;
  /** 1 while writing top-level blocks, and in columns. */
  private depth = 0;

  private readonly names = new Map<string, number>();

  constructor(private readonly targets: MarkdownTargets) {}

  /** Each top-level block by itself, with what it lost and what goes between it and the one before. */
  page(nodes: AdfNode[]): { gap: string; text: string; lost: string[] }[] {
    this.depth = 1;
    let previous = "";
    return nodes.map((node) => {
      this.lost.clear();
      const text = this.block(node);
      const gap = previous ? gapBetween(previous, node.type) : "";
      if (text) previous = node.type;
      return { gap, text, lost: [...this.lost] };
    });
  }

  blocks(nodes: AdfNode[]): string {
    this.depth += 1;
    let text = "";
    let previous = "";
    for (const node of nodes) {
      const block = this.block(node);
      if (!block) continue;
      text += (text ? gapBetween(previous, node.type) : "") + block;
      previous = node.type;
    }
    this.depth -= 1;
    return text;
  }

  private block(node: AdfNode): string {
    const { type, attrs = {}, content = [] } = node;
    for (const mark of node.marks ?? []) this.loseMark(mark.type);
    switch (type) {
      case "paragraph":
        return escapeStart(this.inline(content));
      case "heading":
        return `${"#".repeat(Number(attrs["level"]) || 1)} ${escapeHeading(this.inline(content))}`;
      case "bulletList":
        return content.map((item) => this.item("- ", item)).join("\n");
      case "orderedList":
        return content.map((item, index) => this.item(`${(Number(attrs["order"]) || 1) + index}. `, item)).join("\n");
      case "taskList":
        return this.tasks(content);
      case "decisionList":
        return content.map((item) => quote(`[!DECISION]\n${this.inline(item.content ?? [])}`)).join("\n\n");
      case "blockquote":
        return quote(this.blocks(content));
      case "panel":
        return this.panel(String(attrs["panelType"]), content);
      case "expand":
      case "nestedExpand":
        return `<details>\n<summary>${String(attrs["title"] ?? "").replace(/[<>\n]/g, " ")}</summary>\n\n${this.blocks(content)}\n\n</details>`;
      case "codeBlock":
        return this.code(String(attrs["language"] ?? ""), content.map((child) => child.text ?? "").join(""));
      case "rule":
        return "---";
      case "table":
        return this.table(content);
      case "mediaSingle":
      case "mediaGroup":
        return this.blocks(content);
      case "media":
        return this.picture(node);
      case "extension":
        return this.macro(node);
      case "layoutSection":
        return this.columns(node);
      case "blockCard":
      case "embedCard":
        return this.bigCard(node);
      default:
        return this.unknown(node);
    }
  }

  /** Galley writes these at the top level and in columns, which is all `{toc}` works in. */
  private macro(node: AdfNode): string {
    const { extensionType, extensionKey } = node.attrs ?? {};
    const name = extensionType === CORE_MACROS ? MACROS[String(extensionKey)] : undefined;
    if (!name || this.depth > 1) return this.unknown(node);
    if (Object.keys(macroSettings(node.attrs ?? {})).length) this.lost.add(`${name} settings`);
    return `{${String(extensionKey)}}`;
  }

  private columns(node: AdfNode): string {
    const columns = node.content ?? [];
    if (columns.length < 2 || columns.length > 3 || this.depth > 1) return this.unknown(node);
    const widths = columns.map(({ attrs }) => Number(attrs?.["width"]) || 0);
    if (Math.max(...widths) - Math.min(...widths) > 1) this.lost.add("column widths");
    this.depth -= 1;
    const parts = columns.map(({ content = [] }) => this.blocks(content));
    this.depth += 1;
    return `{columns}\n\n${parts.join("\n\n{column}\n\n")}\n\n{/columns}`;
  }

  private unknown({ type, attrs = {}, content = [] }: AdfNode): string {
    if (type === "layoutSection" || type === "layoutColumn") {
      this.lost.add("columns");
      return this.blocks(content);
    }
    const name = /extension/i.test(type) ? macroName(attrs) : (PARTS[type] ?? UNKNOWN_PART);
    this.lost.add(name);
    return [this.kept(name.replace(/^an? /, "")), this.blocks(content)].filter(Boolean).join("\n\n");
  }

  /** Two placeholders on a page never have the same name, so deleting one says which. */
  private kept(name: string): string {
    const key = name.toLowerCase();
    let count = (this.names.get(key) ?? 0) + 1;
    while (count > 1 && this.names.has(`${key} ${count}`)) count += 1;
    this.names.set(key, count);
    if (count > 1) this.names.set(`${key} ${count}`, 1);
    return `{kept:${escapeText(count === 1 ? name : `${name} ${count}`)}}`;
  }

  /** A card is a link with more to look at. One that embeds a page or lists live results is more than that. */
  private bigCard(node: AdfNode): string {
    const { url, datasource } = node.attrs ?? {};
    if (typeof url !== "string") return this.unknown(node);
    return node.type === "blockCard" && !datasource ? this.card(url) : `${this.unknown({ ...node, content: [] })} ${this.card(url)}`;
  }

  private panel(kind: string, content: AdfNode[]): string {
    if (!PANELS[kind]) this.lost.add("custom panels");
    const gap = content[0]?.type === "paragraph" ? "\n" : "\n\n";
    return quote(`[!${PANELS[kind] ?? "NOTE"}]${gap}${this.blocks(content)}`);
  }

  private code(language: string, source: string): string {
    const ticks = fence(source, "`", 3);
    return `${ticks}${language.replace(/[`\s]/g, "")}\n${source}\n${ticks}`;
  }

  private item(marker: string, { content = [] }: AdfNode): string {
    return marker + indent(this.blocks(content), " ".repeat(marker.length));
  }

  private tasks(items: AdfNode[]): string {
    return items
      .map((item) => {
        if (item.type === "taskList") return `  ${indent(this.tasks(item.content ?? []), "  ")}`;
        if (item.type !== "taskItem") return `- [ ] ${indent(this.unknown(item), "  ")}`;
        return `- [${item.attrs?.["state"] === "DONE" ? "x" : " "}] ${this.inline(item.content ?? [])}`;
      })
      .join("\n");
  }

  private table(rows: AdfNode[]): string {
    this.isInTable = true;
    const aligned = columnAlignments(rows);
    this.keepsAlignment = (cell) => aligned.kept.has(cell);
    const cells = rows.map((row) => (row.content ?? []).map((cell) => this.cell(cell)));
    this.isInTable = false;
    const width = Math.max(1, ...cells.map((row) => row.length));
    const hasHeader = rows[0]?.content?.every((cell) => cell.type === "tableHeader") ?? false;
    if (!hasHeader) {
      this.lost.add("tables without a header row");
      cells.unshift([]);
    }
    const line = (row: string[]): string => `| ${Array.from({ length: width }, (_, column) => row[column] ?? "").join(" | ")} |`;
    return [line(cells[0] ?? []), `|${Array.from({ length: width }, (_, column) => `${RULES[aligned.columns[column] ?? ""] ?? "---"}|`).join("")}`, ...cells.slice(1).map(line)].join("\n");
  }

  /** A Markdown cell holds one line, so paragraphs and list items are joined with line breaks. */
  private cell(cell: AdfNode): string {
    const content = this.keepsAlignment(cell) ? (cell.content ?? []).map(withoutAlignment) : (cell.content ?? []);
    if (content.length > 1 || content.some((node) => node.type !== "paragraph" && node.type !== "mediaSingle")) {
      this.lost.add("lists or several paragraphs in table cells");
    }
    return content.flatMap((node) => this.cellLines(node)).join("<br>");
  }

  private cellLines(node: AdfNode): string[] {
    const { type, content = [] } = node;
    if (type === "paragraph" || type === "heading" || type === "taskItem" || type === "decisionItem") {
      for (const mark of node.marks ?? []) this.loseMark(mark.type);
      return [this.inline(content)];
    }
    if (type === "media") return [this.picture(node)];
    if (type === "codeBlock") return content.flatMap((child) => (child.text ?? "").split("\n")).map((text) => this.inlineCode(text));
    if (type === "listItem") return content.flatMap((child) => this.cellLines(child)).map((line, index) => (index === 0 ? `• ${line}` : line));
    if (content.length) return content.flatMap((child) => this.cellLines(child));
    return [this.unknown(node)];
  }

  /** Neighbours that share their outermost mark are wrapped together, so markers never touch. */
  private inline(nodes: AdfNode[], done: readonly string[] = []): string {
    let text = "";
    for (let start = 0; start < nodes.length; ) {
      const mark = this.nextMark(nodes[start] as AdfNode, done);
      if (!mark) {
        text += this.leaf(nodes[start] as AdfNode);
        start += 1;
        continue;
      }
      const same = JSON.stringify(mark);
      let end = start + 1;
      while (end < nodes.length && JSON.stringify(this.nextMark(nodes[end] as AdfNode, done)) === same) end += 1;
      text += this.wrap(mark, this.inline(nodes.slice(start, end), [...done, mark.type]));
      start = end;
    }
    return text;
  }

  private nextMark(node: AdfNode, done: readonly string[]): { type: string; attrs?: Record<string, unknown> } | undefined {
    const marks = (node.marks ?? []).filter(({ type }) => MARK_ORDER.includes(type) && !done.includes(type));
    return marks.sort((a, b) => MARK_ORDER.indexOf(a.type) - MARK_ORDER.indexOf(b.type))[0];
  }

  private wrap({ type, attrs = {} }: { type: string; attrs?: Record<string, unknown> }, inner: string): string {
    if (type === "link") return this.link(String(attrs["href"] ?? ""), inner);
    if (type === "subsup") return `<${attrs["type"] === "sup" ? "sup" : "sub"}>${inner}</${attrs["type"] === "sup" ? "sup" : "sub"}>`;
    const [open, close] = MARKS[type] ?? ["", ""];
    const [before, middle, after] = splitEnds(inner);
    return middle ? before + open + middle + close + after : inner;
  }

  private link(href: string, inner: string): string {
    return `[${inner}](<${this.targets.link(href).replace(/[<>\\\n]/g, encodeURIComponent)}>)`.replace(/\(<([^\s()<>]*)>\)$/, "($1)");
  }

  private leaf(node: AdfNode): string {
    const { type, attrs = {} } = node;
    for (const mark of node.marks ?? []) if (mark.type !== "code") this.loseMark(mark.type);
    switch (type) {
      case "text": {
        const value = (node.text ?? "").replace(/\s+/g, (space) => (space.includes("\n") ? " " : space));
        return node.marks?.some((mark) => mark.type === "code") ? this.inlineCode(value) : escapeText(value);
      }
      case "hardBreak":
        return "<br>";
      case "status":
        return this.status(String(attrs["color"]), String(attrs["text"] ?? ""));
      case "date": {
        const date = new Date(Number(attrs["timestamp"]));
        return Number.isNaN(date.getTime()) ? "" : `{date:${date.toISOString().slice(0, 10)}}`;
      }
      case "emoji":
        if (!attrs["text"]) this.lost.add("custom emoji");
        return escapeText(String(attrs["text"] || attrs["shortName"] || ""));
      case "mention":
        this.lost.add("mentions");
        return escapeText(String(attrs["text"] || "@someone"));
      case "inlineCard":
        return typeof attrs["url"] === "string" ? this.card(attrs["url"]) : this.unknown(node);
      case "mediaInline":
        return this.picture(node);
      default:
        return this.unknown({ ...node, content: [] }) + (node.content ? ` ${this.inline(node.content)}` : "");
    }
  }

  private status(colour: string, text: string): string {
    return `{status:${STATUS_COLOURS.has(colour) ? colour : "neutral"}:${escapeText(text.replace(/[{}|\s]+/g, " "))}}`;
  }

  /** A link whose text is its own address becomes a smart link again when it is published. */
  private card(url: string): string {
    if (this.targets.link(url) === url) return this.link(url, escapeText(url));
    this.lost.add("live link titles");
    return this.link(url, escapeText(decodeTitle(url)));
  }

  private inlineCode(value: string): string {
    if (!value) return "";
    const ticks = fence(value, "`", 1);
    const pad = /^`|`$/.test(value) ? " " : "";
    const source = this.isInTable ? value.replaceAll("|", "\\|") : value;
    return ticks + pad + source + pad + ticks;
  }

  private picture({ attrs = {}, marks = [] }: AdfNode): string {
    if (marks.some(({ type }) => type === "link")) this.lost.add("links on pictures");
    return this.file(attrs);
  }

  private file(attrs: Record<string, unknown>): string {
    const alt = escapeText(String(attrs["alt"] ?? "").replace(/\s+/g, " "));
    if (attrs["type"] === "external" && typeof attrs["url"] === "string") {
      this.lost.add("pictures from other sites");
      return this.link(attrs["url"], alt || escapeText(attrs["url"]));
    }
    const path = this.targets.picture(String(attrs["id"] ?? ""));
    if (path) return `![${alt}](${path})`;
    this.lost.add("attached files");
    return this.kept(plainName(String(attrs["alt"] ?? "")) || "attached file");
  }

  private loseMark(type: string): void {
    if (!MARK_ORDER.includes(type)) this.lost.add(LOST_MARKS[type] ?? "some formatting");
  }
}
