import type { FootnoteDefinition, List, ListItem, PhrasingContent, Table } from "mdast";
import { toString } from "mdast-util-to-string";
import type { Dialect, Macro, StatusColor, TaskItem } from "./dialect.js";
import { classifyLink, encodePath, escapeHtml, slugify } from "./html.js";
import { type FlowNode, keptIn, markerIn, type ParsedDoc, recogniseAll, type References } from "./parse.js";
import { cellText, columnWidths } from "./table-width.js";
import type { Asset, Heading, Note } from "./types.js";

export interface Rendered {
  /** Parallel to the parsed blocks. */
  blocks: string[];
  /** Footnotes, collected for the end of the document. Empty when there are none. */
  footnotes: string;
  headings: Heading[];
  assets: Asset[];
  notes: Note[];
  /** The same notes, by block. The footnotes come last. */
  blockNotes: Note[][];
  /** Link and image references resolved in each block. */
  blockTargets: string[][];
}

interface Place {
  /** Inside a panel, list, quote, table or another expand, where only the nested kind of expand is allowed. */
  isNested: boolean;
  /** Inside a column, which is narrower than the page. */
  isInColumn?: boolean;
  line: number;
}

const MOST_COLUMNS = 7;
const INLINE_TOKEN = /\{status:(?:(neutral|purple|blue|red|yellow|green):)?([^{}\n]+)\}|\{date:(\d{4}-\d{2}-\d{2})\}|\{kept:([^{}\n]+)\}/gi;
const MACROS: Record<Macro, string> = { toc: "table of contents", children: "list of child pages" };
/** Words in braces that only mean something alone on a line. */
const BLOCK_MARKER = /\{(?:toc|children|\/?columns|column)\}/gi;
/** Ends the name in the note about a `{kept:…}` part. */
export const ONLY_IN_CONFLUENCE = "is only in Confluence.";
const PAIRED_TAGS = new Set(["kbd", "sub", "sup", "u"]);

export function renderDoc(doc: ParsedDoc, docPath: string, dialect: Dialect): Rendered {
  const renderer = new Renderer(doc.references, docPath, dialect);
  const blockNotes: Note[][] = [];
  const blockTargets: string[][] = [];
  const noted = (render: () => string): string => {
    const before = renderer.notes.length;
    const html = render();
    blockNotes.push(renderer.notes.slice(before));
    blockTargets.push(renderer.targets);
    renderer.targets = [];
    return html;
  };
  const blocks = doc.blocks.map(({ node, line }) => noted(() => renderer.flow([node], { isNested: false, line })));
  const footnotes = noted(() => renderer.footnoteList());
  return { blocks, footnotes, headings: renderer.headings, assets: renderer.assets, notes: renderer.notes, blockNotes, blockTargets };
}

function misplaced(marker: string): string {
  const where = `"${marker}" is shown as text. Put it alone on a line with blank lines around it, outside lists, tables, panels and expands.`;
  return marker.includes("column") ? `${where} Columns need {columns}, one or two {column} lines and {/columns}.` : where;
}

function isRealDate(iso: string): boolean {
  const time = Date.parse(`${iso}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(iso);
}

function isTaskList(node: FlowNode): boolean {
  return node.type === "list" && node.children.every((child) => typeof child.checked === "boolean");
}

function endOfRun(nodes: FlowNode[], start: number, matches: (node: FlowNode) => boolean): number {
  const length = nodes.slice(start).findIndex((node) => !matches(node));
  return length === -1 ? nodes.length : start + length;
}

class Renderer {
  readonly headings: Heading[] = [];
  readonly assets: Asset[] = [];
  readonly notes: Note[] = [];
  targets: string[] = [];
  private readonly slugs = new Map<string, number>();
  private readonly footnotes = new Map<string, FootnoteDefinition>();
  private readonly footnoteOrder: string[] = [];

  constructor(
    private readonly references: References,
    private readonly docPath: string,
    private readonly dialect: Dialect,
  ) {}

  flow(nodes: FlowNode[], place: Place): string {
    return nodes.map((node) => this.block(node, this.at(node, place))).join("");
  }

  /** Children keep the nearest known line, because text parsed out of a `<details>` has no position of its own. */
  private at(node: FlowNode, place: Place): Place {
    const line = "position" in node ? node.position?.start.line : undefined;
    return { ...place, line: Math.max(place.line, line ?? 0) };
  }

  private nested(nodes: FlowNode[], place: Place): string {
    return this.flow(recogniseAll(nodes, this.references), { ...place, isNested: true });
  }

  private block(node: FlowNode, place: Place): string {
    switch (node.type) {
      case "paragraph": {
        const marker = place.isNested ? null : markerIn(node);
        if (marker === "toc" || marker === "children") return this.macro(marker, place);
        const kept = keptIn(node);
        if (kept !== null) return this.kept(kept, true, place);
        return this.dialect.paragraph(this.inline(node.children, place));
      }
      case "heading": {
        const text = toString(node);
        const slug = slugify(text, this.slugs);
        this.headings.push({ level: node.depth, text, slug });
        return this.dialect.heading(node.depth, this.inline(node.children, place), slug);
      }
      case "blockquote":
        return this.dialect.quote(this.nested(node.children, place));
      case "list":
        return this.list(node, place);
      case "code":
        return this.code(node.lang ?? "", node.value);
      case "table":
        return this.table(node, place);
      case "thematicBreak":
        return "<hr>";
      case "panel":
        return this.dialect.panel(node.kind, this.nested(node.children, place));
      case "decision":
        return this.dialect.decision(this.lines(node.children, place));
      case "expand":
        return this.dialect.expand(node.title, this.nested(node.children, place) || "<p></p>", place.isNested);
      case "columns":
        return this.dialect.columns(node.columns.map((column) => this.flow(column, { ...place, isInColumn: true }) || "<p></p>"));
      case "footnoteDefinition":
        this.footnotes.set(node.identifier, node);
        return "";
      case "html":
        return this.rawHtml(node.value, place);
      default:
        return "";
    }
  }

  private macro(macro: Macro, place: Place): string {
    const html = this.dialect.macro(macro);
    if (!html) this.note("info", `The ${MACROS[macro]} only works in Confluence, so it is left out here.`, place);
    return html;
  }

  private kept(label: string, isAlone: boolean, place: Place): string {
    this.note("info", `"${label}" ${ONLY_IN_CONFLUENCE} It stays on the page as long as its block here is not edited, but it cannot be copied.`, place);
    return this.dialect.kept(label, isAlone);
  }

  private rawHtml(value: string, place: Place): string {
    const visible = value.replace(/<!--[\s\S]*?-->/g, "").trim();
    if (!visible) return "";
    this.warn("Raw HTML is shown as text. Use Markdown for this part.", place);
    return this.dialect.code("html", visible);
  }

  private code(language: string, source: string): string {
    if (language.toLowerCase() !== "mermaid") return this.dialect.code(language, source);
    const label = /^[ \t]*(?:accTitle|title)(?:[ \t]*:)?[ \t]+(\S.*)$/m.exec(source)?.[1]?.trim() ?? "";
    const html = this.dialect.asset(this.addAsset({ kind: "diagram", label, src: "", code: source }));
    // The app draws a diagram as a block of its own; a marker is text and needs a paragraph around it.
    return html.startsWith("<div") ? html : this.dialect.paragraph(html);
  }

  private addAsset(asset: Omit<Asset, "index">): Asset {
    const added = { ...asset, index: this.assets.length + 1 };
    this.assets.push(added);
    return added;
  }

  private list(list: List, place: Place): string {
    const checkboxes = list.children.filter((item) => typeof item.checked === "boolean").length;
    if (checkboxes > 0 && checkboxes === list.children.length) {
      return this.dialect.taskList(list.children.map((item) => this.task(item, place)));
    }
    const items = list.children.map((item) => `<li>${this.listItem(item, place)}</li>`).join("");
    const start = list.start ?? 1;
    return list.ordered ? `<ol${start === 1 ? "" : ` start="${start}"`}>${items}</ol>` : `<ul>${items}</ul>`;
  }

  private listItem(item: ListItem, place: Place): string {
    const inner = this.nested(item.children, this.at(item, place));
    if (typeof item.checked !== "boolean") return inner;
    return inner.replace(/^(<p>)?/, (open) => open + this.dialect.looseCheckbox(item.checked === true));
  }

  private task(item: ListItem, place: Place): TaskItem {
    const here = { ...this.at(item, place), isNested: true };
    const children = recogniseAll(item.children, this.references);
    // A task holds text, then child tasks. From the first block that is neither, everything follows the task in order.
    const textEnd = endOfRun(children, 0, (node) => node.type === "paragraph");
    const nestedEnd = endOfRun(children, textEnd, isTaskList);
    return {
      done: item.checked === true,
      text: this.lines(children.slice(0, textEnd), here),
      nested: this.flow(children.slice(textEnd, nestedEnd), here),
      after: this.flow(children.slice(nestedEnd), { ...here, isNested: place.isNested }),
    };
  }

  /** Content for blocks that hold a single run of text: paragraphs joined by line breaks. */
  private lines(nodes: FlowNode[], place: Place): string {
    return nodes
      .flatMap((node) => this.toLines(node, place))
      .filter(Boolean)
      .join("<br>");
  }

  private toLines(node: FlowNode, place: Place): string[] {
    if (node.type === "paragraph" || node.type === "heading") return [this.inline(node.children, this.at(node, place))];
    if (node.type === "list") {
      return node.children.flatMap((item) => item.children.flatMap((child) => this.toLines(child, place))).map((line) => `• ${line}`);
    }
    if (node.type === "code") return node.value.split("\n").map((line) => this.dialect.inlineCode(line));
    this.warn("Only text fits here. Move this block outside the decision.", place);
    return "children" in node ? [escapeHtml(toString(node))] : [];
  }

  private table(table: Table, place: Place): string {
    const texts: string[][] = [];
    const rows = table.children.map((row) => {
      const cells = row.children.map((cell, column) => {
        const before = this.assets.length;
        const html = this.inline(cell.children, place);
        return { html, align: table.align?.[column], text: cellText(html, this.assets.length > before) };
      });
      texts.push(cells.map(({ text }) => text));
      return cells;
    });
    const width = rows[0]?.length ?? 0;
    const isCut = table.children.some((row) => row.children.length > width);
    if (isCut) this.warn("A row has more cells than its table, so the extra cells are left out. Write | inside a cell as \\|.", place);
    const pad = Array.from({ length: width }, () => ({ html: "", align: null }));
    if (width > MOST_COLUMNS) {
      this.note("info", `This table has ${width} columns, which is hard to read on a page. Split it, or turn rows into columns.`, place);
    }
    const columns = place.isNested || place.isInColumn ? [] : columnWidths(texts);
    return this.dialect.table(rows[0] ?? [], rows.slice(1).map((row) => [...row, ...pad].slice(0, width)), columns);
  }

  private inline(nodes: PhrasingContent[], place: Place): string {
    let html = "";
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index] as PhrasingContent;
      if (node.type !== "html") {
        html += this.phrase(node, place);
        continue;
      }
      const tag = /^<([a-z]+)>$/i.exec(node.value)?.[1]?.toLowerCase() ?? "";
      const close = PAIRED_TAGS.has(tag)
        ? nodes.findIndex((other, at) => at > index && other.type === "html" && other.value.toLowerCase() === `</${tag}>`)
        : -1;
      if (close === -1) {
        html += this.loneTag(node.value);
        continue;
      }
      const inner = this.inline(nodes.slice(index + 1, close), place);
      html += tag === "kbd" ? this.dialect.key(inner) : `<${tag}>${inner}</${tag}>`;
      index = close;
    }
    return html;
  }

  private loneTag(value: string): string {
    if (/^<br\s*\/?>$/i.test(value)) return "<br>";
    return value.startsWith("<!--") ? "" : escapeHtml(value);
  }

  private phrase(node: PhrasingContent, place: Place): string {
    switch (node.type) {
      case "text":
        return this.text(node.value, place);
      case "strong":
        return `<strong>${this.inline(node.children, place)}</strong>`;
      case "emphasis":
        return `<em>${this.inline(node.children, place)}</em>`;
      case "delete":
        return `<del>${this.inline(node.children, place)}</del>`;
      case "inlineCode":
        return this.dialect.inlineCode(node.value);
      case "break":
        return "<br>";
      case "link":
        return this.link(node.url, node.children, place);
      case "linkReference": {
        const url = this.reference(node.identifier);
        return url === undefined ? this.inline(node.children, place) : this.link(url, node.children, place);
      }
      case "image":
        return this.image(node.url, node.alt ?? "", place);
      case "imageReference":
        return this.image(this.reference(node.identifier) ?? "", node.alt ?? "", place);
      case "footnoteReference":
        return `<sup>[${this.footnoteNumber(node.identifier)}]</sup>`;
      default:
        return "";
    }
  }

  private reference(identifier: string) {
    const url = this.references.definitions.get(identifier)?.url;
    if (url !== undefined) this.targets.push(url);
    return url;
  }

  private text(source: string, place: Place): string {
    // Where a line wraps in the file means nothing, but Atlassian's schema would keep it as a line break.
    const value = source.replace(/[ \t]*\n[ \t]*/g, " ");
    for (const [marker] of value.matchAll(BLOCK_MARKER)) this.warn(misplaced(marker), place);
    let html = "";
    let end = 0;
    for (const match of value.matchAll(INLINE_TOKEN)) {
      html += escapeHtml(value.slice(end, match.index));
      end = match.index + match[0].length;
      const [whole, color, label, date, kept] = match;
      if (kept !== undefined) html += this.kept(kept.trim(), false, place);
      else if (label !== undefined) html += this.dialect.status((color?.toLowerCase() ?? "neutral") as StatusColor, label.trim());
      else if (date !== undefined && isRealDate(date)) html += this.dialect.date(date);
      else {
        this.warn(`"${whole}" is not a real date.`, place);
        html += escapeHtml(whole);
      }
    }
    return html + escapeHtml(value.slice(end));
  }

  private link(url: string, children: PhrasingContent[], place: Place): string {
    const target = classifyLink(url, this.docPath);
    const published = target.kind === "local" ? this.dialect.resolveLocal?.(target.path) : null;
    if (published) return this.dialect.link({ kind: "web", href: published }, this.inline(children, place));
    if (target.kind === "local") {
      const reason = this.dialect.resolveLocal
        ? `"${target.path}" is not a Confluence page yet, so the link to it was left out. Publish it, then update this page.`
        : `The link to "${target.path}" only works in Galley. The text is pasted without it.`;
      this.note("info", reason, place);
    }
    if (target.kind === "unsafe") this.warn(`The link to "${url}" was dropped. Use a web address or a file in this folder.`, place);
    return this.dialect.link(target, this.inline(children, place));
  }

  private image(url: string, alt: string, place: Place): string {
    const target = classifyLink(url, this.docPath);
    if (target.kind === "web" && !target.href.toLowerCase().startsWith("mailto:")) {
      this.note("info", `The picture "${alt || target.href}" lives on the web, so it is pasted as a link.`, place);
      return this.dialect.webImage(target.href, alt);
    }
    if (target.kind !== "local" || !url) {
      this.warn(`The picture "${alt || url}" is outside this folder, so it cannot be shown.`, place);
      return escapeHtml(alt || url);
    }
    const label = alt || (target.path.split("/").pop() ?? "");
    return this.dialect.asset(this.addAsset({ kind: "image", label, src: `/files/${encodePath(target.path)}`, code: "" }));
  }

  private footnoteNumber(identifier: string): number {
    const known = this.footnoteOrder.indexOf(identifier);
    return known === -1 ? this.footnoteOrder.push(identifier) : known + 1;
  }

  footnoteList(): string {
    if (this.footnoteOrder.length === 0) return "";
    const items: string[] = [];
    // A footnote can mention another one, which adds to the list while it is being written.
    for (let index = 0; index < this.footnoteOrder.length; index += 1) {
      const definition = this.footnotes.get(this.footnoteOrder[index] ?? "");
      items.push(`<li>${definition ? this.nested(definition.children, { isNested: true, line: 1 }) : "<p></p>"}</li>`);
    }
    return `<hr><ol>${items.join("")}</ol>`;
  }

  private warn(message: string, place: Place): void {
    this.note("warning", message, place);
  }

  private note(level: Note["level"], message: string, place: Place): void {
    this.notes.push({ level, message, line: place.line });
  }
}
