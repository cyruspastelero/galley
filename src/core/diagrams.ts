import type { Nodes } from "mdast";
import { splitFrontmatter } from "./frontmatter.js";
import { isNestedTooDeeply } from "./nesting.js";
import { toTree } from "./parse.js";

export interface DiagramSource {
  code: string;
  /** The line of the Markdown file that the diagram's first line is on. */
  line: number;
}

/** Every Mermaid diagram in a doc, in reading order. */
export function diagramsIn(markdown: string): DiagramSource[] {
  const { body } = splitFrontmatter(markdown);
  return isNestedTooDeeply(body) ? [] : find(toTree(body));
}

function find(node: Nodes): DiagramSource[] {
  if (node.type === "code") return node.lang?.toLowerCase() === "mermaid" ? [{ code: node.value, line: (node.position?.start.line ?? 0) + 1 }] : [];
  return "children" in node ? node.children.flatMap(find) : [];
}
