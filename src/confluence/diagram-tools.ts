import { isDrawioName } from "./drawio.js";

/** Other apps that put diagrams on Confluence pages, by what the names and keys of their macros have in common. */
const TOOLS = {
  gliffy: /gliffy/i,
  lucidchart: /\blucid/i,
  plantuml: /plant[\s_-]?uml/i,
  mermaid: /mermaid/i,
  excalidraw: /excalidraw/i,
  miro: /\bmiro\b/i,
  mural: /\bmural\b/i,
  visio: /\bvisio\b/i,
  cacoo: /cacoo/i,
  creately: /creately/i,
  whimsical: /whimsical/i,
  figjam: /figjam/i,
  balsamiq: /balsamiq/i,
  graphviz: /graphviz/i,
};
export type DiagramTool = "draw.io" | keyof typeof TOOLS;
export const DIAGRAM_TOOLS = ["draw.io", ...(Object.keys(TOOLS) as (keyof typeof TOOLS)[])] as const;

/** The app that a kept part belongs to. Null for any other part, and for a file that only has the name of an app. */
export function diagramToolOf(name: string): DiagramTool | null {
  if (isDrawioName(name)) return "draw.io";
  if (!/ macro(?: \d+)?$/i.test(name)) return null;
  return DIAGRAM_TOOLS.find((tool) => tool !== "draw.io" && TOOLS[tool].test(name)) ?? null;
}
