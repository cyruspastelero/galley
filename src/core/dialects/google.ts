import type { Cell, Dialect, StatusColor } from "../dialect.js";
import { markerFor } from "../dialect.js";
import { escapeHtml } from "../html.js";
import type { PanelKind } from "../parse.js";

const PANELS: Record<PanelKind, { background: string; label: string }> = {
  info: { background: "#e9f2fe", label: "Note" },
  success: { background: "#efffd6", label: "Tip" },
  note: { background: "#f8eefe", label: "Important" },
  warning: { background: "#fef7c8", label: "Warning" },
  error: { background: "#ffeceb", label: "Caution" },
};
const STATUSES: Record<StatusColor, string> = {
  neutral: "#505258",
  purple: "#803fa5",
  blue: "#1558bc",
  red: "#ae2e24",
  yellow: "#7f5f01",
  green: "#4c6b1f",
};
const MONOSPACE = "font-family:'Courier New',monospace;font-size:10pt";
const BORDER = "border:1px solid #c9ccd1;padding:6px 8px;vertical-align:top";

/** Word processors have no panel or code block. A one-cell table keeps the shading and stays editable. */
function box(background: string, inner: string): string {
  return `<table style="border-collapse:collapse;width:100%"><tbody><tr><td style="background-color:${background};border:1px solid ${background};padding:8px 12px">${inner}</td></tr></tbody></table><p></p>`;
}

function cell(tag: "th" | "td", { html, align }: Cell): string {
  const header = tag === "th" ? ";background-color:#f0f1f2;font-weight:bold" : "";
  return `<td style="${BORDER}${header};text-align:${align ?? "left"}">${html}</td>`;
}

function keepSpaces(source: string): string {
  return escapeHtml(source)
    .replace(/\t/g, "    ")
    .replace(/^ +| {2,}/gm, (spaces) => "&nbsp;".repeat(spaces.length))
    .replace(/\n/g, "<br>");
}

/** Plain HTML with inline styles, for Google Docs, Word, Outlook and similar. */
export const google: Dialect = {
  paragraph: (inner) => `<p>${inner}</p>`,
  heading: (level, inner) => `<h${level}>${inner}</h${level}>`,
  quote: (inner) => `<blockquote style="margin-left:24px;color:#505258">${inner}</blockquote>`,
  code: (_language, source) => box("#f0f1f2", `<p style="${MONOSPACE}">${keepSpaces(source)}</p>`),
  panel: (kind, inner) => box(PANELS[kind].background, `<p><strong>${PANELS[kind].label}</strong></p>${inner}`),
  decision: (inner) => box("#efffd6", `<p><strong>Decision:</strong> ${inner}</p>`),
  expand: (title, inner) => `<p><strong>${escapeHtml(title)}</strong></p>${inner}`,
  columns: (inners) => inners.join(""),
  macro: () => "",
  kept: (label, isAlone) => (isAlone ? `<p><strong>[${escapeHtml(label)}]</strong></p>` : `<strong>[${escapeHtml(label)}]</strong>`),
  taskList: (items) =>
    `<ul style="list-style-type:none">${items
      .map(({ done, text, nested, after }) => `<li>${done ? "☑" : "☐"} ${text}${nested}${after}</li>`)
      .join("")}</ul>`,
  looseCheckbox: (done) => (done ? "☑ " : "☐ "),
  table: (header, rows) =>
    `<table style="border-collapse:collapse"><tbody><tr>${header.map((item) => cell("th", item)).join("")}</tr>${rows
      .map((row) => `<tr>${row.map((item) => cell("td", item)).join("")}</tr>`)
      .join("")}</tbody></table><p></p>`,
  status: (color, text) => `<strong style="color:${STATUSES[color]}">${escapeHtml(text.toUpperCase())}</strong>`,
  date: (iso) => iso,
  inlineCode: (text) => `<span style="${MONOSPACE};background-color:#f0f1f2">${escapeHtml(text)}</span>`,
  key: (inner) => `<span style="${MONOSPACE};background-color:#f0f1f2">${inner}</span>`,
  link: (target, inner) => (target.kind === "web" ? `<a href="${escapeHtml(target.href)}">${inner}</a>` : inner),
  asset: (asset) => `<strong>${escapeHtml(markerFor(asset))}</strong>`,
  webImage: (url, alt) => `<a href="${escapeHtml(url)}">${escapeHtml(alt || url)}</a>`,
};
