import { FONT_STACK, FONT_SIZE, LABEL_SIZE, fontFace, textWidth } from "./lettering.js";
import { drawIcon, type IconSet } from "./icons.js";
import { ICON_MARK, SCREEN_MARK } from "./labels.js";
import { copySafely, identity, isDrawn, readMarkup, safeAttrs, writeAttrs, type Element } from "./markup.js";
import { INK, PAPER, Pen, seedFrom, strokeData, type Ink, type Point } from "./pen.js";
import { polygonPoints, readPath, segmentEnd, type SubPath } from "./path.js";
import { arrow, arrowhead, boundsOf, box, browser, connector, frame, outline, paint, phone, shape, sticky, type Box } from "./shapes.js";
import { HIGHLIGHT_CLASS } from "./catalogue.js";
import { pathsOf } from "./icon-file.js";
import { escapeHtml } from "../core/escape.js";

/** Diagrams made of boxes and lines. The rest are charts, whose colours carry meaning and stay. */
const BOXES_AND_LINES = new Set(["flowchart", "swimlane", "sequence", "state", "er", "class", "mindmap", "architecture", "requirement", "block", "c4", "usecase"]);
const CORNER = 10;
/** How wide Galley shows a drawing. */
const PAGE_WIDTH = 760;
/** The square behind Mermaid's own architecture icons. */
const ICON_TILE = "#087ebf";

interface Scene {
  isChart: boolean;
  icons: IconSet;
  colors: Map<string, string>;
  /** Makes up for the shrinking of a wide drawing on a page. */
  strength: number;
  /** Lanes share their borders, so only the first one draws its top. */
  hasLane: boolean;
  /** Titles of groups, drawn last so that no arrow runs through the words. */
  titles: string[];
}

/** What an element knows from the groups around it. */
interface Place {
  /** Names the element, so its wobble depends on what it is and not on where it comes in the drawing. */
  name: string;
  classes: string;
  fill: string | undefined;
  stroke: string | undefined;
  isMarked: boolean;
  isTinted: boolean;
  /** A dashed answer in a sequence diagram, which gets an open arrowhead. */
  isReply: boolean;
  screen: Element | null;
  group: Box | null;
  /** Where the conditions of an alt or loop frame start: right after its corner flag. */
  condition: number | null;
  /** The outline of a data model's table, for lining up its columns. */
  table: (Box & { hasKeys: boolean }) | null;
}

const classesOf = (element: Element): string => element.attrs["class"] ?? "";
const has = (classes: string, name: string): boolean => classes.split(/\s+/).includes(name);
const elementsOf = (element: Element): Element[] => element.children.filter((child) => typeof child !== "string");

function find(element: Element, test: (element: Element) => boolean): Element | null {
  for (const child of elementsOf(element)) {
    const found = test(child) ? child : find(child, test);
    if (found) return found;
  }
  return null;
}

/** Draws a diagram Mermaid has laid out again, in our pen. The same diagram always gives the same drawing. */
export function fineliner(svg: string, icons: IconSet): string {
  const root = readMarkup(svg);
  const kind = /\bmermaid-([\w-]+)/.exec(classesOf(root))?.[1] ?? "";
  const scene: Scene = { isChart: !BOXES_AND_LINES.has(kind), hasLane: false, titles: [], icons, strength: strengthFor(root.attrs["viewBox"] ?? ""), colors: colorsOf(root.attrs["style"] ?? "") };
  const place: Place = { name: kind, classes: "", fill: undefined, stroke: undefined, isMarked: false, isTinted: false, isReply: false, screen: null, group: null, condition: null, table: null };
  const { style, id: _id, width: _width, ...attrs } = safeAttrs(root.attrs);
  const [, , width, height] = (attrs["viewBox"] ?? "").split(/[ ,]+/);
  const kept = scene.isChart ? { style: (style ?? "").replace(/max-width:[^;]*;?/, "") } : {};
  const body = root.children.map((child) => (typeof child === "string" ? "" : draw(child, place, scene))).join("");
  const head = writeAttrs({ ...attrs, ...kept, width, height, "font-family": FONT_STACK, "font-size": FONT_SIZE });
  return `<svg${head}><style>${fontFace}</style>${body}${scene.titles.join("")}</svg>`;
}

function strengthFor(viewBox: string): number {
  const width = Number(viewBox.split(/[ ,]+/)[2]) || PAGE_WIDTH;
  return 1.12 * Math.min(1.5, Math.max(1, width / PAGE_WIDTH));
}

/** Mermaid names its colours once on the root. Each name leads to another name or to a colour. */
function colorsOf(style: string): Map<string, string> {
  return new Map([...style.matchAll(/(--[\w-]+):((?:[^;(]|\((?:[^()]|\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))*\))*)/g)].map(([, name = "", value = ""]) => [name, value.trim()]));
}

function resolve(value: string | undefined, { colors }: Scene, depth = 0): string | undefined {
  const [, name, fallback] = /^var\((--[\w-]+)(?:,([\s\S]*))?\)$/.exec(value ?? "") ?? [];
  if (name === undefined || depth > 12) return value?.toLowerCase();
  return resolve(colors.get(name) ?? fallback, { colors } as Scene, depth + 1);
}

/** A plain colour, one of Mermaid's variables, or a fill from the same picture. Never an address elsewhere. */
const COLOR = /^(?:#[\da-f]{3,8}|[a-z]+|(?:rgb|hsl)a?\([\d\s.,%/+a-z-]+\)|var\(--[\w-]+\)|url\(#[\w:.-]+\))$/i;

const colorOr = (written: string | undefined, usual: string): string => (written && COLOR.test(written.trim()) ? written.trim() : usual);

const isNone = (color: string | undefined): boolean => color === undefined || color === "none" || color === "transparent";

/** What to put behind the lines: nothing, solid ink for marks such as a start dot, the writer's own colour, or paper. */
function fillOf(element: Element, place: Place, scene: Scene): string | null {
  const written = element.attrs["fill"] ?? place.fill;
  const color = resolve(written, scene);
  if (isNone(color)) return null;
  if (scene.isChart) return colorOr(written, PAPER);
  if (color === INK) return INK;
  return written!.startsWith("var(") || place.isTinted ? PAPER : colorOr(written, PAPER);
}

function inkOf(element: Element, place: Place, scene: Scene): Ink | null {
  const written = element.attrs["stroke"] ?? place.stroke;
  if (isNone(resolve(written, scene))) return null;
  const isDashed = !isNone(element.attrs["stroke-dasharray"]) || /dotted|dashed/.test(place.classes);
  const isThick = /thickness-thick/.test(place.classes);
  return { isDashed, ...(isThick ? { weight: 1.7 } : {}), ...(scene.isChart ? { color: colorOr(written, INK), weight: 0.7 } : {}) };
}

function draw(element: Element, place: Place, scene: Scene): string {
  const { tag, attrs } = element;
  if (tag === "a") return drawChildren(element, place, scene);
  if (tag === "title" || tag === "desc") return `<${tag}>${element.children.map((child) => (typeof child === "string" ? escapeHtml(child) : "")).join("")}</${tag}>`;
  if (!isDrawn(tag)) return "";
  if (tag === "defs" || tag === "clipPath" || /Gradient$/.test(tag)) return copySafely(element);
  if (tag === "text") return drawText(element, place, scene);
  if (tag === "g" || tag === "svg") return drawGroup(element, place, scene);
  const pen = new Pen(seedFrom(`${place.name}|${tag}|${JSON.stringify(attrs)}`), scene.strength);
  const drawn = drawShape(element, place, scene, pen);
  const around = writeAttrs({ transform: attrs["transform"], opacity: attrs["opacity"], "clip-path": safeAttrs(attrs)["clip-path"] });
  return around && drawn ? `<g${around}>${drawn}</g>` : drawn;
}

function drawChildren(element: Element, place: Place, scene: Scene): string {
  return elementsOf(element).map((child) => draw(child, place, scene)).join("");
}

function drawGroup(element: Element, place: Place, scene: Scene): string {
  const { attrs } = element;
  const classes = classesOf(element);
  if (has(classes, "swimlane")) return drawLane(element, place, scene);
  const isNode = has(classes, "node") || /(^|\s)(mindmap-node|architecture-service)(\s|$)/.test(classes);
  const isGroup = has(classes, "cluster") || has(classes, "architecture-group");
  const outer = isGroup ? find(element, ({ tag }) => tag === "rect") : null;
  const inside: Place = {
    name: attrs["data-id"] ?? place.name,
    classes: `${place.classes} ${classes}`,
    fill: attrs["fill"] ?? place.fill,
    stroke: attrs["stroke"] ?? place.stroke,
    isMarked: place.isMarked || has(classes, HIGHLIGHT_CLASS),
    isTinted: place.isTinted || attrs["data-color-id"] !== undefined,
    isReply: has(classes, "message") && find(element, (child) => has(classesOf(child), "messageLine1")) !== null,
    screen: isNode ? find(element, (child) => has(classesOf(child), SCREEN_MARK)) : place.screen,
    condition: has(classes, "fragment") ? conditionStart(element) : place.condition,
    group: outer ? boxOf(outer) : isNode ? null : place.group,
    table: isNode ? tableOf(element) : place.table,
  };
  const body = drawChildren(element, inside, scene);
  if (!body) return "";
  const kept = safeAttrs(attrs);
  const own = writeAttrs({ transform: kept["transform"], opacity: kept["opacity"], "clip-path": kept["clip-path"], ...identity(attrs), ...(scene.isChart ? { fill: kept["fill"], "font-size": kept["font-size"], "text-anchor": kept["text-anchor"] } : {}) });
  return `<g${own}>${body}</g>`;
}

function drawLane(element: Element, place: Place, scene: Scene): string {
  const part = (name: string): Box | null => {
    const rect = find(element, (child) => has(classesOf(child), name));
    return rect && boxOf(rect);
  };
  const [body, title] = [part("swimlane-body"), part("swimlane-title")];
  if (!body || !title) return "";
  const [left, top] = [Math.min(body.x, title.x), Math.min(body.y, title.y)];
  const [right, bottom] = [Math.max(body.x + body.w, title.x + title.w), Math.max(body.y + body.h, title.y + title.h)];
  const isAcross = title.x < body.x;
  const pen = new Pen(seedFrom(element.attrs["data-id"] ?? ""), scene.strength);
  const rule = (...ends: [Point, Point]): string => pen.trace(pen.move(...ends), { weight: 0.61 });
  const first = scene.hasLane ? "" : isAcross ? rule([left, top], [right, top]) : rule([left, top], [left, bottom]);
  scene.hasLane = true;
  const sides = isAcross
    ? rule([left, top], [left, bottom]) + rule([right, top], [right, bottom]) + rule([left, bottom], [right, bottom]) + rule([body.x, top], [body.x, bottom])
    : rule([left, top], [right, top]) + rule([left, bottom], [right, bottom]) + rule([right, top], [right, bottom]) + rule([left, body.y], [right, body.y]);
  const isMarked = has(classesOf(element), HIGHLIGHT_CLASS);
  const titles = elementsOf(element)
    .filter(({ tag }) => tag === "text")
    // A name that fits across its band is easier to read than one on its side.
    .map((text) => (textWidth(textOf(text), FONT_SIZE) + 16 < title.w ? { ...text, attrs: { ...text.attrs, transform: "" } } : text))
    .map((text) => drawText(text, { ...place, isMarked }, scene));
  return `<g${writeAttrs(identity(element.attrs))}>${first}${sides}${titles.join("")}</g>`;
}

function conditionStart(fragment: Element): number | null {
  const flag = find(fragment, (child) => has(classesOf(child), "labelBox"));
  const [path] = flag ? (pathsOf(flag) ?? []) : [];
  if (!path) return null;
  const { x, w } = boundsOf(path);
  return x + w + 14;
}

function tableOf(element: Element): Place["table"] {
  if (!find(element, (child) => has(classesOf(child), "attribute-name"))) return null;
  const outer = find(element, (child) => has(classesOf(child), "outer-path"));
  const hasKeys = find(element, (child) => has(classesOf(child), "attribute-keys") && textOf(child).trim() !== "") !== null;
  return outer && { ...boxOf(outer), hasKeys };
}

function boxOf({ attrs }: Element): Box {
  const n = (name: string): number => Number.parseFloat(attrs[name] ?? "0") || 0;
  return { x: n("x"), y: n("y"), w: n("width"), h: n("height") };
}

function drawShape(element: Element, place: Place, scene: Scene, pen: Pen): string {
  const classes = classesOf(element);
  if (has(classes, ICON_MARK)) return drawMark(element, classes, scene);
  if (has(classes, SCREEN_MARK)) return wireframe(element, classes, pen);
  const paths = pathsOf(element);
  if (!paths) return "";
  if (place.screen && !/marker/.test(place.classes)) return paths[0] ? (/\bphone\b/.test(classesOf(place.screen)) ? phone : browser)(pen, boundsOf(paths[0])) : "";
  if (/\bnode-line-/.test(classes)) return "";
  const isIdea = has(classes, "node-bkg") && /\bmindmap/.test(place.classes);
  const fill = isIdea ? PAPER : fillOf(element, place, scene);
  const ink = isIdea ? {} : inkOf(element, place, scene);
  if (/\b(marker|arrowhead|arrow)\b/.test(`${classes} ${place.classes.split(/\s+/).at(-1)}`) && !scene.isChart) return drawMarker(pen, element, paths, fill, place.isReply);
  if (element.tag === "rect") return drawRect(pen, element, classes, place, scene, fill, ink);
  if (element.tag === "circle" || element.tag === "ellipse") return drawOval(pen, element, fill, ink);
  if (element.tag === "line" && /loopLine/.test(classes)) return connector(pen, paths[0]!, { weight: 0.61, isDashed: place.classes.includes("loopSection") });
  if (/\bactor-line\b/.test(classes)) return connector(pen, paths[0]!, { weight: 0.66, isDashed: true });
  if (has(classes, "labelBox")) return paths.map((path) => tab(pen, path)).join("");
  if (has(classes, "divider")) return paths.filter((path) => !path.isClosed && isHeaderLine(path, element, place)).map((path) => connector(pen, path, { weight: 0.85 })).join("");
  if (!ink && fill) return paths.map((path) => paint(dataOf(path), fill, chartAttrs(element, scene))).join("");
  if (!ink) return "";
  return paths.map((path) => (path.isClosed ? outline(pen, path, fill, ink) : fill && scene.isChart ? paint(dataOf(path), fill, chartAttrs(element, scene)) + connector(pen, path, ink) : connector(pen, path, ink))).join("");
}

const chartAttrs = (element: Element, scene: Scene): string => (scene.isChart ? writeAttrs({ "fill-opacity": element.attrs["fill-opacity"] }) : "");

/** Mermaid rules a table off in every direction. By hand it gets one line, under the name. */
function isHeaderLine(path: SubPath, element: Element, place: Place): boolean {
  if (!/\ber\b/.test(place.classes) && !/M[^M]+Z/.test(element.attrs["d"] ?? "")) return true;
  const [end] = path.segments.map(segmentEnd);
  const first = readPath(element.attrs["d"] ?? "")?.find((other) => !other.isClosed);
  return !!end && Math.abs(end[1] - path.start[1]) < 0.5 && first?.start[1] === path.start[1];
}

function dataOf(path: SubPath): string {
  let at = path.start;
  const curves = path.segments.map((segment) => {
    const from = at;
    at = segmentEnd(segment);
    return segment.isLine ? ([...from, ...at, ...at] as const) : segment.curve;
  });
  return strokeData({ start: path.start, curves }) + (path.isClosed ? "Z" : "");
}

function drawMark(element: Element, classes: string, scene: Scene): string {
  const icon = scene.icons[classes.split(/\s+/)[1] ?? ""];
  const { w } = boundsOf(pathsOf(element)![0]!);
  return icon ? drawIcon(icon, w) : "";
}

/** A few lines and a button under the words, enough to read as a screen. */
function wireframe(element: Element, classes: string, pen: Pen): string {
  const [, kind, from] = classes.split(/\s+/);
  const { w, h } = boundsOf(pathsOf(element)![0]!);
  const top = Number(from) + 12;
  const line = (y: number, to: number): string => pen.trace(pen.move([w * 0.08, y], [w * to, y]), { weight: 0.66 });
  if (kind === "browser") return line(top, 0.92) + line(top + 11, 0.6);
  const button: Box = { x: w * 0.06, y: h - 34, w: w * 0.88, h: 20 };
  return line(top, 0.92) + line(top + 11, 0.56) + shape(pen, pen.rounded(button.x, button.y, button.w, button.h, 7), null, { weight: 0.8 });
}

function drawMarker(pen: Pen, element: Element, paths: SubPath[], fill: string | null, isOpen: boolean): string {
  return paths
    .map((path) => {
      if (element.tag === "circle") return drawOval(pen, element, fill === INK ? INK : PAPER, {});
      const points: Point[] | null = polygonPoints(path, 0.01) ?? null;
      const head = points && fill === INK ? arrowhead(points) : null;
      if (head) return arrow(pen, head.tip, head.back, { isOpen });
      return path.isClosed ? outline(pen, path, fill === INK ? INK : PAPER, { weight: 0.88 }) : connector(pen, path, { weight: 0.88 });
    })
    .join("");
}

function drawOval(pen: Pen, { attrs }: Element, fill: string | null, ink: Ink | null): string {
  const n = (name: string): number => Number.parseFloat(attrs[name] ?? "0") || 0;
  const [rx, ry] = [n("rx") || n("r"), n("ry") || n("r")];
  const ring = pen.oval(n("cx"), n("cy"), rx, ry);
  return (fill ? paint(`${strokeData(ring)}Z`, fill) : "") + (ink && fill !== INK ? pen.trace(ring, ink) : "");
}

function drawRect(pen: Pen, element: Element, classes: string, place: Place, scene: Scene, fill: string | null, ink: Ink | null): string {
  const area = boxOf(element);
  if (!(area.w > 0 && area.h > 0)) return "";
  const rx = Number.parseFloat(element.attrs["rx"] ?? "0") || 0;
  if (scene.isChart) {
    const back = fill ? `<rect${writeAttrs({ ...area, w: undefined, h: undefined, width: area.w, height: area.h, rx: rx || undefined, fill, "fill-opacity": element.attrs["fill-opacity"] })}/>` : "";
    return back + (ink ? box(pen, area, null, ink, 0.3) : "");
  }
  if (/\b(edgeLabel|edge-label)\b|LabelBox/.test(`${place.classes} ${classes}`)) return `<rect x="${area.x}" y="${area.y}" width="${area.w}" height="${area.h}" fill="${PAPER}"/>`;
  if (element.attrs["fill"] === ICON_TILE) return "";
  if (place.group) return frame(pen, area);
  if (has(classes, "inner")) return pen.trace(pen.move([area.x, area.y], [area.x + area.w, area.y]), ink ?? {});
  if (has(classes, "note") || /\bnote\b/.test(place.classes)) return sticky(pen, area);
  if (/activation/.test(classes)) return box(pen, area, PAPER, {}, 0.22);
  if (fill === INK) return box(pen, area, INK, { weight: 0.5 }, 0.2);
  if (!ink) return fill && fill !== PAPER ? paint(`M${area.x} ${area.y}h${area.w}v${area.h}h${-area.w}Z`, fill) : "";
  if (has(classes, "outer-path")) return box(pen, area, fill, ink);
  const isPill = rx >= area.h / 2 - 1;
  return shape(pen, pen.rounded(area.x, area.y, area.w, area.h, isPill ? area.h / 2 : Math.max(rx, CORNER)), fill, ink);
}

/** The corner flag of an alt or loop frame: only its two inner sides, since the frame draws the others. */
function tab(pen: Pen, path: SubPath): string {
  const points = polygonPoints(path, 0.01) ?? [];
  const paper = paint(dataOf(path), PAPER);
  return paper + points.slice(1, -1).map((point, index) => pen.trace(pen.move(point, points[index + 2]!), { weight: 0.7 })).join("");
}

function drawText(element: Element, place: Place, scene: Scene): string {
  const { attrs } = element;
  const isLabel = /edgeLabel|messageText|loopText|labelText|sectionTitle|attribute-(type|keys)/.test(`${place.classes} ${classesOf(element)}`);
  const size = scene.isChart ? Number.parseFloat(resolve(attrs["font-size"], scene) ?? "") || undefined : isLabel ? LABEL_SIZE : undefined;
  const lines = linesOf(element);
  const isTitle = place.group !== null && /\bcluster\b/.test(place.classes) && lines.length > 0;
  const column = columnOf(element, place);
  const condition = /loopText|sectionTitle/.test(classesOf(element)) ? place.condition : null;
  const x = isTitle ? place.group!.x + 14 : (condition ?? column?.x);
  const anchor = isTitle || condition !== null ? "start" : (column?.anchor ?? attrs["text-anchor"]);
  const crosses = !scene.isChart && /messageText|loopText|sectionTitle/.test(classesOf(element));
  const written = attrs["fill"] ?? place.fill;
  const isOwnColor = !scene.isChart && written !== undefined && !written.startsWith("var(") && !place.isTinted;
  const isField = /\b(attribute-|member\b)/.test(classesOf(element));
  const marks = place.isMarked && !isField ? lines.map((line) => highlight(line, x, anchor, size ?? FONT_SIZE, scene.strength)).join("") : "";
  const head = writeAttrs({ x: x ?? attrs["x"], y: attrs["y"], "text-anchor": anchor, transform: attrs["transform"] || undefined, "font-size": size, "dominant-baseline": attrs["dominant-baseline"], fill: isOwnColor ? colorOr(written, INK) : INK, "xml:space": attrs["xml:space"], ...(crosses ? { stroke: PAPER, "stroke-width": 5, "stroke-linejoin": "round", "paint-order": "stroke" } : {}) });
  const text = `${marks}<text${head}>${element.children.map((child) => span(child, x)).join("")}</text>`;
  if (!isTitle) return text;
  scene.titles.push(`<g${writeAttrs({ "data-id": place.name })}>${lines.map((line) => paper(line, x!)).join("")}${text}</g>`);
  return "";
}

function span(child: Element | string, x: number | undefined): string {
  if (typeof child === "string") return escapeHtml(child);
  if (child.tag === "a") return child.children.map((inner) => span(inner, x)).join("");
  if (child.tag !== "tspan") return "";
  const { attrs } = child;
  const kept = writeAttrs({ x: attrs["x"] === undefined ? undefined : (x ?? attrs["x"]), y: attrs["y"], dx: attrs["dx"], dy: attrs["dy"], "font-style": attrs["font-style"], "text-decoration": attrs["text-decoration"] });
  return `<tspan${kept}>${child.children.map((inner) => span(inner, x)).join("")}</tspan>`;
}

interface Line {
  x: number;
  y: number;
  text: string;
}

const textOf = (element: Element): string => element.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");

function linesOf(element: Element): Line[] {
  const x = Number.parseFloat(element.attrs["x"] ?? "0");
  const y = Number.parseFloat(element.attrs["y"] ?? "0");
  const spans = elementsOf(element).filter(({ attrs }) => attrs["y"] !== undefined || attrs["x"] !== undefined);
  if (!spans.length) return [{ x, y, text: textOf(element) }];
  return spans.map((part) => ({ x: Number.parseFloat(part.attrs["x"] ?? `${x}`), y: Number.parseFloat(part.attrs["y"] ?? `${y}`), text: textOf(part) }));
}

/** White behind the words of a title, a little wider than they are. */
function paper({ text, y }: Line, x: number): string {
  return `<rect${writeAttrs({ x: x - 4, y: y - FONT_SIZE, width: Math.round(textWidth(text, FONT_SIZE)) + 8, height: FONT_SIZE + 6, fill: PAPER })}/>`;
}

function highlight(line: Line, x: number | undefined, anchor: string | undefined, size: number, strength: number): string {
  if (!line.text.trim()) return "";
  const width = textWidth(line.text, size);
  const start = (x ?? line.x) - (anchor === "middle" ? width / 2 : anchor === "end" ? width : 0);
  const pen = new Pen(seedFrom(line.text), strength);
  return pen.swipe(start - 6, line.y - size * 0.32 - 6.5, width + 14, 16);
}

/** A field of a data model: its key on the left, then its name, with its type on the right. */
function columnOf(element: Element, place: Place): { x: number; anchor: string } | null {
  const kind = /attribute-(keys|name|type)/.exec(classesOf(element))?.[1];
  const row = place.table;
  if (!kind || !row) return null;
  if (kind === "type") return { x: row.x + row.w - 13, anchor: "end" };
  return { x: row.x + (kind === "keys" ? 13 : row.hasKeys ? 43 : 13), anchor: "start" };
}
