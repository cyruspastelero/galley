import { extname, relative, sep } from "node:path";
import { type Drawing, showDrawings } from "../core/dialects/preview.js";
import { encodePath } from "../core/html.js";
import type { Doc } from "../core/types.js";
import type { DocStore } from "../server/store.js";
import type { AdfNode } from "./adf.js";
import { findDrawioMacros, isDrawioMacro } from "./drawio.js";
import type { PageLink } from "./links.js";
import type { Originals } from "./originals.js";
import { PICTURE_TYPES } from "./publish.js";
import { macroName } from "./to-markdown.js";

/**
 * The doc with the saved picture in place of the grey box, for each draw.io part that has one. Only what the app shows
 * changes. The part itself, its Markdown and what is published stay the same.
 */
export async function withDrawings(doc: Doc, link: PageLink | undefined, readOriginals: (link: PageLink) => Promise<Originals | null>, store: DocStore): Promise<Doc> {
  if (!link?.diagrams?.some(({ preview }) => preview) || !doc.blocks.some(({ html }) => html.includes("kept"))) return doc;
  const originals = await readOriginals(link);
  if (!originals) return doc; // Nobody knows which part is which diagram.
  const drawings = new Map<string, Drawing>();
  for (const [label, name] of labelsOf(originals)) {
    const [found, ...others] = link.diagrams.filter((diagram) => diagram.name === name);
    // Two pages can each have a diagram with this name. A wrong picture is worse than none.
    if (!found?.preview || others.length) continue;
    const path = relative(store.root, found.preview).split(sep).join("/");
    if (path.startsWith("../") || !PICTURE_TYPES[extname(path).toLowerCase()] || (await store.isGone(path))) continue;
    drawings.set(label, { name, src: `/files/${encodePath(path)}` });
  }
  if (drawings.size === 0) return doc;
  return { ...doc, blocks: doc.blocks.map((block) => ({ ...block, html: showDrawings(block.html, (label) => drawings.get(label.toLowerCase())) })) };
}

/** What each draw.io macro is called in the doc, numbered as the import does it, and its diagram. */
function labelsOf({ blocks }: Originals): Map<string, string> {
  const labels = new Map<string, string>();
  const counts = new Map<string, number>();
  const visit = (node: AdfNode): void => {
    if (isDrawioMacro(node)) {
      const label = macroName(node.attrs ?? {}).toLowerCase();
      const count = (counts.get(label) ?? 0) + 1;
      counts.set(label, count);
      labels.set(count === 1 ? label : `${label} ${count}`, findDrawioMacros([{ ...node, content: [] }])[0]?.name ?? "");
    }
    node.content?.forEach(visit);
  };
  for (const { nodes } of blocks) nodes.forEach(visit);
  return labels;
}
