import type { AdfNode } from "./adf.js";
import { isDrawioMacro } from "./drawio.js";
import { type Move, moveLinks } from "./fresh-links.js";
import type { Original } from "./originals.js";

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
  return blocks.map((block) => ({ ...block, nodes: moveNodes(block.nodes, move), lost: block.lost.filter((name) => name !== "inline comments") }));
}

export function moveNodes(nodes: readonly AdfNode[], move: Move): AdfNode[] {
  return nodes.map((node) => moveFiles(moveLinks(node, move), move));
}

function moveFiles(node: AdfNode, move: Move): AdfNode {
  const { marks, content, ...rest } = node;
  const kept = marks?.filter(({ type }) => type !== "annotation");
  const attrs = node.attrs ?? {};
  return {
    ...rest,
    ...(isFile(node) ? { attrs: { ...attrs, id: move.files.get(String(attrs["id"])) ?? attrs["id"], collection: `contentId-${move.to.id}` } } : {}),
    ...(kept?.length ? { marks: kept } : {}),
    ...(content ? { content: content.map((child) => moveFiles(child, move)) } : {}),
  };
}
