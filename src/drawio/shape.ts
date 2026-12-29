export type Style = Readonly<Record<string, string>>;

/** `ellipse;whiteSpace=wrap;html=1`: a name without a value is one of draw.io's ready-made styles. */
export function readStyle(source: string): Style {
  const style: Record<string, string> = Object.create(null);
  for (const part of source.split(";")) {
    const at = part.indexOf("=");
    if (at === -1 && part.trim()) style[part.trim()] = "";
    else if (at > 0) style[part.slice(0, at).trim()] = part.slice(at + 1).trim();
  }
  return style;
}

/** What shapes are for, in words that also say how Mermaid draws them. The first match wins. */
const SHAPES: [RegExp, string][] = [
  [/^(?:rhombus|mxgraph\.flowchart\.decision|mxgraph\.bpmn\.gateway.*)$/, "decision"],
  [/^(?:mxgraph\.flowchart\.(?:terminator|start_\d))$/, "start or end"],
  [/^(?:cylinder\d?|datastore|mxgraph\.flowchart\.(?:database|stored_data|direct_data))$/, "database"],
  [/^(?:document|mxgraph\.flowchart\.(?:document2?|multi-document))$/, "document"],
  [/^(?:process|mxgraph\.flowchart\.predefined_process)$/, "subprocess"],
  [/^(?:hexagon|mxgraph\.flowchart\.preparation)$/, "preparation"],
  [/^(?:parallelogram|mxgraph\.flowchart\.data)$/, "input or output"],
  [/^(?:actor|umlActor)$/, "person"],
  [/^(?:cloud|mxgraph\.(?:aws\w*|cisco\w*|office|networks\d?)(?:\.\w+)*\.cloud)$/, "cloud"],
  [/^(?:doubleEllipse|mxgraph\.flowchart\.on-page_reference)$/, "circle"],
  [/^(?:flexArrow|singleArrow|doubleArrow|mxgraph\.arrows\d?\..+)$/, "block arrow"],
  [/^umlLifeline$/, "lifeline"],
];
const PICTURES = /^(?:image$|mxgraph\.(?:aws|azure|gcp|cisco|kubernetes|office|network|ios|android|rack|signs|webicons|mscae|ibm|sap|veeam|citrix|salesforce|alibaba|digitalocean|active_directory|eip|electrical))/;

function nameOf(style: Style): string {
  if (style["shape"]) return style["shape"];
  return ["rhombus", "ellipse", "triangle", "image", "swimlane", "text", "line", "group"].find((name) => name in style) ?? "";
}

export function isPicture(style: Style): boolean {
  return PICTURES.test(nameOf(style)) || "image" in style;
}
export function isText(style: Style): boolean {
  return "text" in style || style["shape"] === "text";
}
export function isLine(style: Style): boolean {
  return "line" in style || style["shape"] === "line";
}
export function isLane(style: Style): boolean {
  return "swimlane" in style || style["shape"] === "swimlane";
}
/** draw.io's own way to group parts draws nothing. */
export function isUnseen(style: Style): boolean {
  return "group" in style || (style["strokeColor"] === "none" && (style["fillColor"] ?? "none") === "none");
}

/** "decision", "database", or for a picture its own name, such as "lambda". */
export function shapeOf(style: Style, size: { width: number; height: number }): string {
  const name = nameOf(style);
  const known = SHAPES.find(([pattern]) => pattern.test(name));
  if (known) return known[1];
  if (isPicture(style)) return pictureName(style) || "picture";
  if (name === "ellipse") return size.width > size.height * 1.3 ? "start or end" : "circle";
  if (!name || name === "rect" || name === "label" || name === "ext") {
    if (style["rounded"] !== "1") return "box";
    return Number(style["arcSize"] ?? 0) >= 40 ? "start or end" : "rounded box";
  }
  if (name.startsWith("stencil(")) return "custom shape";
  return readable(name) || "box";
}

function pictureName({ resIcon, grIcon, shape = "", image = "" }: Style): string {
  const file = /([\w-]+)\.(?:svg|png|gif|jpe?g)$/i.exec(image)?.[1] ?? "";
  return readable(resIcon || grIcon || file || shape.replace(/\.(?:resourceIcon|productIcon|groupCenter|group)$/, ""));
}

/** The last part of a long name, as words. */
function readable(name: string): string {
  return (name.split(".").at(-1) ?? "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[^\p{L}\p{N}]+/gu, " ").trim().toLowerCase().slice(0, 40);
}
