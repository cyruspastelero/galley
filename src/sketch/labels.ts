import { browserBar } from "./shapes.js";

/**
 * How an icon or a screen gets into a diagram: its name in front of the label, `A[sketch:lock Sign in]`.
 * Mermaid lays the label out with the space we ask for and carries a marker, which the pen later replaces.
 */
export const SCREENS = { "phone-screen": "phone", "browser-screen": "browser" } as const;
export type ScreenName = keyof typeof SCREENS;
export const isScreen = (name: string): name is ScreenName => Object.hasOwn(SCREENS, name);

export const ICON_MARK = "galley-icon";
export const SCREEN_MARK = "galley-screen";
const ICON = 28;
const ICON_ALONE = 40;
const GAP = 8;
const PHONE = { w: 62, h: 142 };
const BROWSER = { w: 128, h: 82 };

export const IN_LABEL = /sketch:([a-z][a-z0-9-]*)[ \t]*/;
const LEADING = /^\s*sketch:([a-z][a-z0-9-]*)(?:[ \t]+|\s*<br\s*\/?>\s*|\s*$)([\s\S]*)$/;
/** Formatting and character codes are Mermaid's to read, so those labels keep Mermaid's own layout. */
const MARKUP = /[*_`#&<\\]/;

interface Request {
  font: { family: string; size: number; weight: number };
  measurer: { width(text: string, font: Request["font"], style: number): number };
  metrics: { ascent: number; lineHeight: number };
  maxWidth?: number;
}
interface Fragment {
  tag: "g" | "path" | "text";
  attrs?: Record<string, string | number>;
  children?: (Fragment | string)[];
}
interface LabelBox {
  width: number;
  height: number;
  baseline: number;
  node: Fragment;
}

const marker = (kind: string, name: string, width: number, height = width): Fragment => ({ tag: "path", attrs: { class: `${kind} ${name}`, d: `M0,0L${width},${height}` } });

function wrap(text: string, width: number, request: Request): string[] {
  return text.split(/<br\s*\/?>|\n/i).flatMap((part) => {
    const lines: string[] = [];
    for (const word of part.trim().split(/\s+/)) {
      const longer = lines.length ? `${lines.at(-1)} ${word}` : word;
      if (lines.length && request.measurer.width(longer, request.font, 0) <= width) lines[lines.length - 1] = longer;
      else lines.push(word);
    }
    return lines;
  });
}

function textBlock(lines: string[], centre: number, top: number, { metrics }: Request): Fragment[] {
  return lines.map((line, index) => ({
    tag: "text",
    attrs: { x: centre, y: top + index * metrics.lineHeight + metrics.ascent, "text-anchor": "middle" },
    children: [line],
  }));
}

function iconBeside(name: string, text: string, request: Request): LabelBox {
  if (!text.trim()) return { width: ICON_ALONE, height: ICON_ALONE, baseline: ICON_ALONE * 0.75, node: marker(ICON_MARK, name, ICON_ALONE) };
  const lines = wrap(text, Math.max(60, (request.maxWidth ?? 120) - ICON - GAP), request);
  const width = Math.max(...lines.map((line) => request.measurer.width(line, request.font, 0)));
  const height = Math.max(ICON, lines.length * request.metrics.lineHeight);
  const icon: Fragment = { tag: "g", attrs: { transform: `translate(0,${((height - ICON) / 2).toFixed(2)})` }, children: [marker(ICON_MARK, name, ICON)] };
  const texts = textBlock(lines, ICON + GAP + width / 2, (height - lines.length * request.metrics.lineHeight) / 2, request);
  return { width: ICON + GAP + width, height, baseline: request.metrics.ascent, node: { tag: "g", children: [icon, ...texts] } };
}

function screen(name: ScreenName, text: string, request: Request): LabelBox {
  const least = name === "phone-screen" ? PHONE : BROWSER;
  const lines = text.trim() ? wrap(text, Math.max(least.w, 90), request) : [];
  const width = Math.max(least.w, ...lines.map((line) => request.measurer.width(line, request.font, 0)));
  const words = lines.length * request.metrics.lineHeight;
  const height = Math.max(least.h, words + (name === "phone-screen" ? 78 : 52));
  const top = name === "phone-screen" ? 14 : browserBar({ w: width, h: height }) + 6;
  return { width, height, baseline: top + request.metrics.ascent, node: { tag: "g", children: [marker(SCREEN_MARK, `${SCREENS[name]} ${Math.round(top + words)}`, width, height), ...textBlock(lines, width / 2, top, request)] } };
}

/** A label that starts with an icon or a screen, laid out as one block. Undefined leaves it to Mermaid. */
export function labelBox(raw: string, request: Request, hasIcon: (name: string) => boolean): LabelBox | undefined {
  const [, name = "", text = ""] = LEADING.exec(raw) ?? [];
  if (MARKUP.test(text.replace(/<br\s*\/?>/gi, ""))) return undefined;
  if (isScreen(name)) return screen(name, text, request);
  return name && hasIcon(name) ? iconBeside(name, text, request) : undefined;
}

export function inlineIcon(source: string, request: Request, hasIcon: (name: string) => boolean): LabelBox | undefined {
  const [, name = ""] = IN_LABEL.exec(source) ?? [];
  if (!hasIcon(name)) return undefined;
  return { width: ICON + GAP, height: ICON, baseline: ICON * 0.72, node: marker(ICON_MARK, name, ICON) };
}

/** `icon: "sketch:lock"` and the shorter `icon: "lock"` both work. */
export function glyphName(written: string): string {
  return written.replace(/^sketch:/, "");
}

export function glyph(written: string, size: number, hasIcon: (name: string) => boolean): Fragment | null {
  const name = glyphName(written);
  return hasIcon(name) ? marker(ICON_MARK, name, size) : null;
}

