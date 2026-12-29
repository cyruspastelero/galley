import type { Cell, Dialect, TaskItem } from "../dialect.js";
import { markerFor } from "../dialect.js";
import { escapeHtml } from "../html.js";

/** Atlassian's editor replaces ids on paste; they only have to be present for the block to be recognised. */
const LOCAL_ID = "galley";

const ALIGNMENTS = { right: "end", center: "center" } as const;

function cell(tag: "th" | "td", { html, align }: Cell, width: number | undefined): string {
  const mark = align === "right" || align === "center" ? ALIGNMENTS[align] : null;
  const paragraph = `<p>${html}</p>`;
  return `<${tag}${width ? ` data-colwidth="${width}"` : ""}>${mark ? `<div class="fabric-editor-block-mark fabric-editor-align-${mark}" data-align="${mark}">${paragraph}</div>` : paragraph}</${tag}>`;
}

function openTaskList(items: string): string {
  return items ? `<div data-node-type="actionList" data-task-list-local-id="${LOCAL_ID}">${items}</div>` : "";
}

/** Action items hold one line of text. Anything else an item contains goes right after it, between two lists. */
function taskList(items: TaskItem[]): string {
  let html = "";
  let open = "";
  for (const item of items) {
    open += `<div data-task-local-id="${LOCAL_ID}" data-task-state="${item.done ? "DONE" : "TODO"}">${item.text}</div>${item.nested}`;
    if (!item.after) continue;
    html += openTaskList(open) + item.after;
    open = "";
  }
  return html + openTaskList(open);
}

/**
 * Attribute names come from the parse rules in @atlaskit/adf-schema, the schema Confluence's own editor uses.
 * test/confluence.test.ts feeds this output through that schema.
 */
export const confluence: Dialect = {
  paragraph: (inner) => `<p>${inner}</p>`,
  heading: (level, inner) => `<h${level}>${inner}</h${level}>`,
  quote: (inner) => `<blockquote>${inner}</blockquote>`,
  code: (language, source) =>
    `<pre${language ? ` data-language="${escapeHtml(language)}"` : ""}><code>${escapeHtml(source)}</code></pre>`,
  panel: (kind, inner) => `<div data-panel-type="${kind}"><div data-panel-content="true">${inner}</div></div>`,
  decision: (inner) =>
    `<ol data-node-type="decisionList" data-decision-list-local-id="${LOCAL_ID}"><li data-decision-local-id="${LOCAL_ID}" data-decision-state="DECIDED">${inner}</li></ol>`,
  expand: (title, inner, isNested) =>
    `<div data-node-type="${isNested ? "nestedExpand" : "expand"}" data-title="${escapeHtml(title)}" data-expanded="true">${inner}</div>`,
  columns: (inners) => {
    const width = Math.floor(10_000 / inners.length) / 100;
    const column = (inner: string): string => `<div data-layout-column="true" data-column-width="${width}"><div data-layout-content="true">${inner}</div></div>`;
    return `<div data-layout-section="true">${inners.map(column).join("")}</div>`;
  },
  macro: (macro) =>
    `<div data-node-type="extension" data-extension-type="com.atlassian.confluence.macro.core" data-extension-key="${macro}" data-layout="default" data-parameters="${escapeHtml('{"macroParams":{}}')}"></div>`,
  kept: (label, isAlone) => (isAlone ? `<p><strong>[${escapeHtml(label)}]</strong></p>` : `<strong>[${escapeHtml(label)}]</strong>`),
  taskList,
  looseCheckbox: (done) => (done ? "☑ " : "☐ "),
  table: (header, rows, columns) => {
    const row = (tag: "th" | "td", cells: Cell[]): string => `<tr>${cells.map((item, index) => cell(tag, item, columns[index])).join("")}</tr>`;
    const width = columns.reduce((sum, column) => sum + column, 0);
    const size = width ? ` data-layout="center" data-table-width="${width}"` : "";
    return `<table${size}><tbody>${row("th", header)}${rows.map((cells) => row("td", cells)).join("")}</tbody></table>`;
  },
  status: (color, text) =>
    `<span data-node-type="status" data-color="${color}" data-local-id="${LOCAL_ID}" data-style="">${escapeHtml(text)}</span>`,
  date: (iso) => `<span data-node-type="date" data-timestamp="${Date.parse(`${iso}T00:00:00Z`)}">${iso}</span>`,
  inlineCode: (text) => `<code>${escapeHtml(text)}</code>`,
  key: (inner) => `<code>${inner}</code>`,
  link: (target, inner) => (target.kind === "web" ? `<a href="${escapeHtml(target.href)}">${inner}</a>` : inner),
  asset: (asset) => `<strong>${escapeHtml(markerFor(asset))}</strong>`,
  webImage: (url, alt) => `<a href="${escapeHtml(url)}">${escapeHtml(alt || url)}</a>`,
};
