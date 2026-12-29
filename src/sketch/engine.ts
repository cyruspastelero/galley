import { createMermaid, type ExtensionPlugin, type Mermaid, type MermaidConfig } from "mermaid";
import { FONT_SIZE, FONT_STACK, fontTable } from "./lettering.js";
import { fineliner } from "./fineliner.js";
import { builtInIcons, type IconSet } from "./icons.js";
import { IN_LABEL, glyph, inlineIcon, labelBox } from "./labels.js";
import { tidy, type FlowLayout } from "./layout.js";
import { copySafely, readMarkup } from "./markup.js";
import { INK, PAPER } from "./pen.js";

/** What Mermaid read, kept for the advice in lint.ts. */
export interface SyntaxNode {
  type: string;
  range?: { start: number; end: number };
  children?: SyntaxNode[];
  [field: string]: unknown;
}

export interface Drawing {
  svg: string;
  width: number;
  height: number;
  /** Mermaid's name for the kind of diagram, such as "flowchart". */
  kind: string;
  isSketch: boolean;
  tree: SyntaxNode | null;
}

/** How a diagram that opts out of the sketch looks. The app adds its own font. */
export interface PlainLook {
  config: MermaidConfig;
  fontFace: string;
}

export interface DrawOptions {
  icons?: IconSet;
  plain?: PlainLook;
}

/** Charts need colours to tell their parts apart. These are pale, so ink stays readable on all of them. */
const TINTS = ["#ffe28a", "#d3e2ef", "#f7d5c8", "#d6e7d0", "#e4d9ef", "#f3e7c9", "#cdd6de", "#f9dfe8"];
const numbered = (name: string, from: number, amount: number): Record<string, string> =>
  Object.fromEntries(Array.from({ length: amount }, (_, index) => [`${name}${from + index}`, TINTS[index % TINTS.length]!]));

const sketchConfig: MermaidConfig = {
  securityLevel: "strict",
  startOnLoad: false,
  theme: "base",
  fontFamily: FONT_STACK,
  fontSize: FONT_SIZE,
  // Diagram text may lay itself out, but not change what labels are measured in.
  secure: ["secure", "securityLevel", "startOnLoad", "maxTextSize", "maxEdges", "fontFamily", "fontSize", "theme", "themeVariables", "themeCSS"],
  themeVariables: {
    background: PAPER,
    primaryColor: PAPER,
    primaryTextColor: INK,
    primaryBorderColor: INK,
    secondaryColor: PAPER,
    secondaryBorderColor: INK,
    secondaryTextColor: INK,
    tertiaryColor: PAPER,
    tertiaryBorderColor: INK,
    tertiaryTextColor: INK,
    lineColor: INK,
    textColor: INK,
    edgeLabelBackground: PAPER,
    pieStrokeColor: INK,
    pieOuterStrokeColor: "transparent",
    ...numbered("pie", 1, 12),
    ...numbered("cScale", 0, 12),
    ...numbered("git", 0, 8),
    ...numbered("fillType", 0, 8),
    sectionBkgColor: "#f4f6f8",
    altSectionBkgColor: PAPER,
    taskBkgColor: TINTS[1],
    activeTaskBkgColor: TINTS[0],
    doneTaskBkgColor: TINTS[6],
    xyChart: { plotColorPalette: `${TINTS[0]}, ${INK}, ${TINTS[1]}, ${TINTS[2]}` },
    fontSize: `${FONT_SIZE}px`,
    fontFamily: FONT_STACK,
  },
  flowchart: { nodeSpacing: 44, rankSpacing: 48, minNodeWidth: 62, wrappingWidth: 96 },
  er: { entityPadding: 9 },
  sequence: { mirrorActors: false, height: 46, width: 146 },
};

export const plainLook: PlainLook = {
  fontFace: "",
  config: {
    securityLevel: "strict",
    startOnLoad: false,
    theme: "base",
    themeVariables: {
      background: "#ffffff",
      primaryColor: "#f2f2f2",
      primaryTextColor: "#171717",
      primaryBorderColor: "#a8a8a8",
      secondaryColor: "#fafafa",
      secondaryBorderColor: "#c9c9c9",
      tertiaryColor: "#ffffff",
      lineColor: "#4d4d4d",
      edgeLabelBackground: "#ffffff",
      fontSize: "15px",
      fontFamily: "Arimo, Arial, Helvetica, sans-serif",
    },
    flowchart: { nodeSpacing: 28, rankSpacing: 32, padding: 10 },
  },
};

function sketchExtension(icons: IconSet, isSwimlane: boolean, keep: (tree: SyntaxNode) => void): ExtensionPlugin {
  const hasIcon = (name: string): boolean => Object.hasOwn(icons, name);
  return {
    kind: "extension",
    id: "galley-sketch",
    claims: ["icons"],
    postParse: (tree) => (keep(tree as unknown as SyntaxNode), tree),
    postLayout: (laidOut) => {
      if (laidOut.units === "px" && laidOut.diagram === "flowchart") tidy({ layout: laidOut.layout, flow: (laidOut.layout as { flow: FlowLayout["flow"] }).flow } as unknown as FlowLayout, isSwimlane);
      return laidOut;
    },
    label: { box: (raw, request) => labelBox(raw, request, hasIcon) },
    inline: [{ pattern: IN_LABEL, box: (source, request) => inlineIcon(source, request, hasIcon) }],
    glyphs: { glyph: (name, { size }) => glyph(name, size, hasIcon) },
  } as ExtensionPlugin;
}

/** The classic look has no icons, so their names are left out rather than printed. */
const withoutIcons = {
  kind: "extension",
  id: "galley-classic",
  inline: [{ pattern: IN_LABEL, box: () => ({ width: 0, height: 0, baseline: 0, node: { tag: "g" } }) }],
} as ExtensionPlugin;

/** `look: classic` in a diagram's own front matter is Mermaid's usual way to ask for the plain look. */
async function wantsPlain(mermaid: Mermaid, code: string): Promise<boolean> {
  const { config } = await mermaid.parse(code);
  return "look" in config && (config.look as string) !== "handDrawn";
}

/** Draws one diagram without a browser. Throws a MermaidError when it cannot be read. */
export async function drawDiagram(code: string, { icons = builtInIcons, plain = plainLook }: DrawOptions = {}): Promise<Drawing> {
  const mermaid = createMermaid();
  const isSketch = !(await wantsPlain(mermaid, code));
  let tree: SyntaxNode | null = null;
  await mermaid.registerPlugins([isSketch ? sketchExtension(icons, /^\s*swimlane\b/m.test(code), (found) => (tree = found)) : withoutIcons]);
  // The font tables, not the browser's own measuring, so the app and the command line agree on every line break.
  mermaid.initialize(isSketch ? { ...sketchConfig, deterministic: true, fontTables: [fontTable] } : plain.config);
  const { svg, width, height, diagramType } = await mermaid.render("galley", code);
  return { svg: isSketch ? fineliner(svg, icons) : plainSvg(svg, width, height, plain), width, height, kind: diagramType, isSketch, tree };
}

/** Mermaid's own drawing, with the font it needs and without links or pictures. */
function plainSvg(svg: string, width: number, height: number, { fontFace }: PlainLook): string {
  const root = readMarkup(svg);
  const { style = "", ...attrs } = root.attrs;
  root.attrs = { ...attrs, style: style.replace(/max-width:[^;]*;?/, ""), width: String(width), height: String(height) };
  return copySafely(root).replace(/^<svg[^>]*>/, (open) => `${open}${fontFace && `<style>${fontFace}</style>`}`);
}
