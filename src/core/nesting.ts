const MAX_DEPTH = 60;

/** Finds documents that would exhaust the parser: thousands of quotes, lists or details inside one another. */
export function isNestedTooDeeply(markdown: string): boolean {
  return markdown.split("\n").some((line) => countMarkers(line) > MAX_DEPTH) || detailsDepth(markdown) > MAX_DEPTH;
}

/** Quote and list markers at the start of a line. */
function countMarkers(line: string): number {
  const marker = /[ \t]*(?:>|[-+*](?=[ \t])|\d{1,9}[.)](?=[ \t]))/y;
  let count = 0;
  while (count <= MAX_DEPTH && marker.test(line)) count += 1;
  return count;
}

function detailsDepth(markdown: string): number {
  let depth = 0;
  let deepest = 0;
  for (const [tag] of markdown.replace(/`[^`\n]*`/g, "").matchAll(/<\/?details\b/gi)) {
    depth = Math.max(0, depth + (tag.startsWith("</") ? -1 : 1));
    deepest = Math.max(deepest, depth);
  }
  return deepest;
}

interface TreeNode {
  type: string;
  children?: TreeNode[];
}

/** Walks without recursion, because the tree it measures may be too deep for that. */
export function isTreeTooDeep(root: TreeNode): boolean {
  let level = [root];
  for (let depth = 0; level.length > 0; depth += 1) {
    if (depth > MAX_DEPTH * 2) return true;
    level = level.flatMap((node) => node.children ?? []);
  }
  return false;
}
