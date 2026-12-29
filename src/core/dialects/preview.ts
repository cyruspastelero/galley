import type { Cell, Dialect } from "../dialect.js";
import { encodePath, escapeHtml } from "../html.js";

function cell(tag: "th" | "td", { html, align }: Cell): string {
  return `<${tag}${align ? ` style="text-align:${align}"` : ""}>${html}</${tag}>`;
}

export interface Drawing {
  name: string;
  src: string;
}
const KEPT_BOX = /<div class="macro kept">([^<]*)<small>Shown in Confluence<\/small><\/div>/g;
const unescape = (text: string): string => text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&");

/** Puts a picture in place of the box of each kept part that `find` knows by its label. */
export function showDrawings(html: string, find: (label: string) => Drawing | undefined): string {
  return html.replace(KEPT_BOX, (box, label: string) => {
    const drawing = find(unescape(label));
    if (!drawing) return box;
    const name = escapeHtml(drawing.name);
    return `<figure class="drawing"><img src="${escapeHtml(drawing.src)}" alt="draw.io diagram: ${name}"><figcaption><span>${name}</span><small>Edited in Confluence</small></figcaption></figure>`;
  });
}

/** What the app shows. The class names are the contract with web/. */
export const preview: Dialect = {
  paragraph: (inner) => `<p>${inner}</p>`,
  heading: (level, inner, slug) => `<h${level} id="${escapeHtml(slug)}">${inner}</h${level}>`,
  quote: (inner) => `<blockquote>${inner}</blockquote>`,
  code: (language, source) =>
    `<pre class="code" data-language="${escapeHtml(language)}" tabindex="0"><code>${escapeHtml(source)}</code></pre>`,
  panel: (kind, inner) => `<div class="panel panel-${kind}">${inner}</div>`,
  decision: (inner) => `<div class="decision">${inner}</div>`,
  expand: (title, inner) => `<details class="expand"><summary>${escapeHtml(title)}</summary>${inner}</details>`,
  columns: (inners) => `<div class="columns">${inners.map((inner) => `<div>${inner}</div>`).join("")}</div>`,
  macro: (macro) =>
    `<div class="macro">${macro === "toc" ? "Table of contents" : "Child pages"}<small>Confluence fills this in</small></div>`,
  kept: (label, isAlone) =>
    isAlone
      ? `<div class="macro kept">${escapeHtml(label.charAt(0).toUpperCase() + label.slice(1))}<small>Shown in Confluence</small></div>`
      : `<span class="kept" title="Shown in Confluence">${escapeHtml(label)}</span>`,
  taskList: (items) =>
    `<ul class="tasks">${items
      .map(
        ({ done, text, nested, after }) =>
          `<li class="task${done ? " is-done" : ""}"><span class="task-box" role="img" aria-label="${done ? "Done" : "To do"}"></span><div>${text}${nested}${after}</div></li>`,
      )
      .join("")}</ul>`,
  looseCheckbox: (done) => `<span class="task-box${done ? " is-done" : ""}" role="img" aria-label="${done ? "Done" : "To do"}"></span> `,
  table: (header, rows) =>
    `<div class="table-wrap" tabindex="0"><table><thead><tr>${header.map((item) => cell("th", item)).join("")}</tr></thead><tbody>${rows
      .map((row) => `<tr>${row.map((item) => cell("td", item)).join("")}</tr>`)
      .join("")}</tbody></table></div>`,
  status: (color, text) => `<span class="status status-${color}">${escapeHtml(text)}</span>`,
  date: (iso) => {
    const label = new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
    return `<time class="date" datetime="${iso}">${label}</time>`;
  },
  inlineCode: (text) => `<code>${escapeHtml(text)}</code>`,
  key: (inner) => `<kbd>${inner}</kbd>`,
  link: (target, inner) => {
    if (target.kind === "web") return `<a href="${escapeHtml(target.href)}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
    if (target.kind === "anchor") return `<a href="#${escapeHtml(encodeURIComponent(target.slug))}" data-anchor>${inner}</a>`;
    if (target.kind === "unsafe") return inner;
    if (target.path.toLowerCase().endsWith(".md")) return `<a href="#/${escapeHtml(encodePath(target.path))}">${inner}</a>`;
    return `<a href="/files/${escapeHtml(encodePath(target.path))}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
  },
  asset: (asset) =>
    asset.kind === "diagram"
      ? `<div class="diagram" data-asset="${asset.index}"><pre>${escapeHtml(asset.code)}</pre></div>`
      : `<img data-asset="${asset.index}" src="${escapeHtml(asset.src)}" alt="${escapeHtml(asset.label)}">`,
  // Not loaded: opening a document must never make a request to another machine.
  webImage: (url, alt) =>
    `<a class="web-image" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(alt || "Picture on the web")}</a>`,
};
