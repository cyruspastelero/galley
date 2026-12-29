import type { Nodes } from "mdast";
import { splitFrontmatter } from "./frontmatter.js";
import { classifyLink } from "./html.js";
import { isNestedTooDeeply } from "./nesting.js";
import { toTree } from "./parse.js";

/** The files in the docs folder that a doc links to or shows, by path. A link that leads out of the folder is left out. */
export function linkedFiles(markdown: string, path: string): string[] {
  const { body } = splitFrontmatter(markdown);
  return isNestedTooDeeply(body) ? [] : [...new Set(find(toTree(body), path))];
}

function find(node: Nodes, path: string): string[] {
  const inside = "children" in node ? node.children.flatMap((child) => find(child, path)) : [];
  if (node.type !== "link" && node.type !== "image" && node.type !== "definition") return inside;
  const target = classifyLink(node.url, path);
  return target.kind === "local" && node.url && !node.url.startsWith("#") ? [target.path, ...inside] : inside;
}
