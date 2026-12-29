import type { AdfNode } from "./adf.js";
import { isDrawioMacro } from "./drawio.js";
import type { Original } from "./originals.js";

/** What has to change in the blocks of a page before another page can hold them. */
export interface Move {
  from: { id: string };
  to: { id: string; url: string };
  /** Ids of files on the new page, by their id on the old one. */
  files: ReadonlyMap<string, string>;
}

const isFile = ({ type, attrs }: AdfNode): boolean => /^media(Inline)?$/.test(type) && attrs?.["type"] !== "external";

export function filesIn(nodes: readonly AdfNode[]): string[] {
  return nodes.flatMap((node) => [...(isFile(node) ? [String(node.attrs?.["id"] ?? "")] : []), ...filesIn(node.content ?? [])]);
}

/** Macros keep working only when they do not depend on the page they were on. Diagram apps store their drawing there. */
export function macrosTiedTo(pageId: string, nodes: readonly AdfNode[]): string[] {
  return nodes.flatMap((node) => {
    const inside = macrosTiedTo(pageId, node.content ?? []);
    if (!/extension$/i.test(node.type)) return inside;
    const key = String(node.attrs?.["extensionKey"] ?? "macro");
    const settings = JSON.stringify(node.attrs ?? {});
    const isTied = isDrawioMacro(node) || /gliffy/i.test(settings) || new RegExp(`(?<!\\d)${pageId}(?!\\d)`).test(settings);
    return isTied ? [key, ...inside] : inside;
  });
}

/** Points files and links at the new page. Comments stay behind, because Confluence ties them to the old one. */
export function moveBlocks(blocks: readonly Original[], move: Move): Original[] {
  return blocks.map((block) => ({ ...block, nodes: block.nodes.map((node) => moveNode(node, move)), lost: block.lost.filter((name) => name !== "inline comments") }));
}

function moveNode(node: AdfNode, move: Move): AdfNode {
  const { marks, content, ...rest } = node;
  const kept = marks?.filter(({ type }) => type !== "annotation").map((mark) => (mark.type === "link" ? { ...mark, attrs: { ...mark.attrs, href: moveLink(mark.attrs?.["href"], move) } } : mark));
  return {
    ...rest,
    ...(rest.attrs ? { attrs: moveAttrs(node, move) } : {}),
    ...(kept?.length ? { marks: kept } : {}),
    ...(content ? { content: content.map((child) => moveNode(child, move)) } : {}),
  };
}

function moveAttrs(node: AdfNode, move: Move): Record<string, unknown> {
  const attrs = node.attrs ?? {};
  if (isFile(node)) return { ...attrs, id: move.files.get(String(attrs["id"])) ?? attrs["id"], collection: `contentId-${move.to.id}` };
  return /Card$/.test(node.type) && attrs["url"] ? { ...attrs, url: moveLink(attrs["url"], move) } : attrs;
}

function moveLink(href: unknown, { from, to }: Move): unknown {
  if (typeof href !== "string" || !URL.canParse(href) || new URL(href).hostname !== new URL(to.url).hostname) return href;
  const { pathname, searchParams, hash } = new URL(href);
  const isOld = /\/pages\/(\d+)(?:\/|$)/.exec(pathname)?.[1] === from.id || searchParams.get("pageId") === from.id;
  return isOld ? to.url + hash : href;
}
