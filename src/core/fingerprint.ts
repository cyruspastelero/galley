import { classifyLink } from "./html.js";
import { hashText, type ParsedDoc } from "./parse.js";

type Tree = Record<string, unknown> & { type: string };

/** How the Markdown was typed, not what it says. */
const SPELLING = new Set(["position", "spread", "data", "label", "identifier", "referenceType"]);

/**
 * One hash for each block of a doc, and one more for its footnotes when it has any. It changes when the block says
 * something else, but not when a table is lined up or a line is wrapped. `address` names the file a link or picture leads
 * to in a way that stays the same when docs move.
 */
export function fingerprints(doc: ParsedDoc, docPath: string, address: (path: string) => string): { blocks: string[]; footnotes: string } {
  const { definitions } = doc.references;
  const footnotes = new Map<string, Tree>();
  const order: string[] = [];

  const url = (value: string): string => {
    const target = classifyLink(value, docPath);
    return target.kind === "local" && value ? `${address(target.path)}#${target.fragment}` : value.trim();
  };
  const numberOf = (identifier: string): number => (order.includes(identifier) ? order.indexOf(identifier) + 1 : order.push(identifier));
  const simplify = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(simplify);
    if (typeof value !== "object" || value === null) return value;
    const node = value as Tree;
    const identifier = String(node["identifier"] ?? "");
    if (node.type === "text") return { type: "text", value: String(node["value"]).replace(/[ \t]*\n[ \t]*/g, " ") };
    if (node.type === "footnoteReference") return { type: node.type, number: numberOf(identifier) };
    if (node.type === "footnoteDefinition") {
      footnotes.set(identifier, node);
      return null;
    }
    const kept: Tree = { type: node.type };
    for (const name of Object.keys(node).sort()) if (!SPELLING.has(name)) kept[name] = simplify(node[name]);
    if (node.type === "linkReference" || node.type === "imageReference") {
      const definition = definitions.get(identifier);
      if (definition) Object.assign(kept, { type: node.type.replace("Reference", ""), title: definition.title ?? null, url: url(definition.url) });
    } else if (typeof node["url"] === "string") kept["url"] = url(node["url"]);
    return kept;
  };

  const blocks = doc.blocks.map(({ node }) => hashText(JSON.stringify(simplify(node))));
  const notes: unknown[] = [];
  // A footnote can mention another one, which adds to the list while it is being read.
  for (let index = 0; index < order.length; index += 1) notes.push(simplify(footnotes.get(order[index] ?? "")?.["children"]) ?? null);
  return { blocks, footnotes: notes.length ? hashText(JSON.stringify(["footnotes", notes])) : "" };
}
