import { withinLimit } from "../core/time-limit.js";
import { readArrows } from "./arrows.js";
import { ancestorsOf, type Cell, type CellList, readCells } from "./cells.js";
import { DrawioError, openDrawio, type PageSource } from "./file.js";
import { Names } from "./names.js";
import { areaOf, isInside, placesOf } from "./place.js";
import { isLane, isLine, isPicture, isText, isUnseen, shapeOf } from "./shape.js";
import type { Box, DrawioPage, Group, LooseText } from "./types.js";

/** For all pages together. A diagram people can read has a few hundred. */
const MOST_CELLS = 20_000;
/** Above this, comparing every box with every other takes too long. */
const MOST_PLACED = 3000;
/** How far below a picture its name can be. */
const CAPTION_GAP = 30;

/** Only a command reads these files, so nothing else waits for it. A slow computer needs seconds for the first label alone. */
const LIMIT_MS = 15_000;

/** What every page of a draw.io file says. A page that cannot be read is empty, and says why in `problems`. */
export function readDrawio(bytes: Uint8Array): DrawioPage[] {
  const read = withinLimit(() => {
    const { pages, vars } = openDrawio(bytes);
    let left = MOST_CELLS;
    return pages.map((source) => {
      const page = readPage(source, vars, left);
      left = Math.max(0, left - (source.root?.children.length ?? 0));
      return page;
    });
  }, LIMIT_MS);
  if (!read) throw new DrawioError("It takes too long to read.");
  return read.value;
}

function readPage({ name, root, problem }: PageSource, vars: Record<string, string>, limit: number): DrawioPage {
  if (!root) return { name, unread: problem, flow: "down", boxes: [], groups: [], arrows: [], texts: [], problems: [problem] };
  return new PageReader(name, readCells(root, vars, limit)).read();
}

export class PageReader {
  readonly cells: ReadonlyMap<string, Cell>;
  readonly problems: string[];
  private readonly above = new Map<string, Cell[]>();
  private readonly children = new Map<string, Cell[]>();
  private readonly layers: Cell[] = [];
  /** Cells whose words are a part of another one: rows, captions and labels. By their own number. */
  private readonly partOf = new Map<string, { owner: string; row?: string }>();
  private readonly rows = new Map<string, string[]>();
  private readonly captions = new Map<string, string>();
  private readonly ids = new Map<string, string>();

  constructor(private readonly name: string, { cells, problems }: CellList) {
    this.cells = cells;
    this.problems = problems;
  }

  read(): DrawioPage {
    this.arrange();
    const places = placesOf(this.cells.values(), (cell) => this.above.get(cell.id)?.[0]);
    const drawn = [...this.cells.values()].filter((cell) => cell.kind === "box" && !this.isOnArrow(cell));
    for (const cell of drawn) this.readTable(cell);
    const parts = drawn.filter(({ id }) => !this.partOf.has(id));
    const ends = new Set([...this.cells.values()].flatMap(({ kind, source, target }) => (kind === "arrow" ? [source, target] : [])));
    const isLoose = (cell: Cell): boolean => isText(cell.style) && !ends.has(cell.id) && !this.children.has(cell.id);
    const solid = parts.filter((cell) => !isLoose(cell) && !isLine(cell.style));
    this.readCaptions(solid, parts.filter(isLoose), places);
    const texts = parts.filter((cell) => isLoose(cell) && !this.partOf.has(cell.id));

    const holders = new Map<string, string>();
    const containers = new Set(solid.filter((cell) => this.holdsBoxes(cell)).map(({ id }) => id));
    const byPosition = this.readPositions(solid, texts, containers, places, holders);
    const parentOf = (cell: Cell): string | null => holders.get(cell.id) ?? this.above.get(cell.id)?.find(({ id }) => containers.has(id))?.id ?? null;

    const isEmpty = (cell: Cell): boolean => !this.wordsOf(cell) && !isPicture(cell.style) && !ends.has(cell.id) && !this.rows.has(cell.id) && !containers.has(cell.id);
    const known = solid.filter((cell) => !isEmpty(cell));
    this.count(solid.filter((cell) => isEmpty(cell) && !("group" in cell.style)).length, "shape has no words and no arrows", "shapes have no words and no arrows");
    this.count(parts.filter((cell) => isLine(cell.style) && !this.isInTable(cell)).length, "plain line is not an arrow", "plain lines are not arrows");
    this.count(known.filter((cell) => shapeOf(cell.style, cell.place) === "block arrow").length, "block arrow is attached to nothing, so only the picture shows what it points at", "block arrows are attached to nothing, so only the picture shows what they point at");

    const names = new Names();
    for (const cell of known) this.ids.set(cell.id, names.add(this.wordsOf(cell), shapeOf(cell.style, cell.place)));
    const idOf = (id: string | null): string | null => (id === null ? null : (this.ids.get(id) ?? null));
    const groups = known.filter(({ id }) => containers.has(id)).map((cell): Group => ({
      id: this.ids.get(cell.id)!,
      words: this.wordsOf(cell),
      kind: isLane(cell.style) ? "lane" : "group",
      group: idOf(parentOf(cell)),
      ...(byPosition.has(cell.id) ? { isByPosition: true as const } : {}),
      ...(!this.wordsOf(cell) && isUnseen(cell.style) ? { isUnseen: true as const } : {}),
      ...this.hidden(cell),
    }));
    const boxes = known.filter(({ id }) => !containers.has(id)).map((cell): Box => {
      const rows = this.rows.get(cell.id);
      const layer = this.layers.length > 1 ? this.layerOf(cell) : "";
      return {
        id: this.ids.get(cell.id)!,
        words: this.wordsOf(cell),
        shape: rows ? "table" : shapeOf(cell.style, cell.place),
        group: idOf(parentOf(cell)),
        ...(rows ? { rows } : {}),
        ...(layer ? { layer } : {}),
        ...(cell.link ? { link: cell.link } : {}),
        ...this.hidden(cell),
      };
    });
    const loose = texts.filter((cell) => cell.words).map((cell): LooseText => ({ words: cell.words, group: idOf(parentOf(cell)), ...this.hidden(cell) }));
    const { arrows, flow } = readArrows(this, places, containers);
    return { name: this.name, flow, boxes, groups, arrows, texts: loose, problems: this.problems };
  }

  /** The box or group that a cell is or belongs to, and the row in it. Null for one that is not listed. */
  boxOf(id: string): { id: string; row?: string } | null {
    const part = this.partOf.get(id);
    const own = this.ids.get(part?.owner ?? id);
    return own === undefined ? null : { id: own, ...(part?.row ? { row: part.row } : {}) };
  }
  listed(): Iterable<[string, string]> {
    return this.ids;
  }
  labelsOn(arrow: Cell): string[] {
    return (this.children.get(arrow.id) ?? []).filter(({ kind, words }) => kind === "box" && words).map(({ words }) => words);
  }
  hidden(cell: Cell): { isHidden?: true } {
    const isShown = cell.isVisible && (this.above.get(cell.id) ?? []).every(({ isVisible, isCollapsed }) => isVisible && !isCollapsed);
    return isShown ? {} : { isHidden: true };
  }
  parentOf(cell: Cell): Cell | undefined {
    return this.above.get(cell.id)?.[0];
  }
  count(amount: number, one: string, many: string): void {
    if (amount) this.problems.push(`${amount} ${amount === 1 ? one : many}.`);
  }

  private arrange(): void {
    let circles = 0;
    for (const cell of this.cells.values()) {
      const { cells, isCircle } = ancestorsOf(cell, this.cells);
      if (isCircle) circles += 1;
      this.above.set(cell.id, cells);
      const [parent] = cells;
      if (cell.kind === "other") {
        if (parent && cells.length === 1) this.layers.push(cell);
      } else if (parent) {
        const siblings = this.children.get(parent.id);
        if (siblings) siblings.push(cell);
        else this.children.set(parent.id, [cell]);
      }
    }
    this.count(circles, "part is said to be inside each other with another, so its place is not known", "parts are said to be inside each other, so their place is not known");
  }

  private wordsOf(cell: Cell): string {
    return cell.words || (this.captions.get(cell.id) ?? "");
  }
  private isOnArrow(cell: Cell): boolean {
    return this.above.get(cell.id)?.some(({ kind }) => kind === "arrow") ?? false;
  }
  private isInTable(cell: Cell): boolean {
    return this.above.get(cell.id)?.some(({ id }) => this.rows.has(id)) ?? false;
  }
  private layerOf(cell: Cell): string {
    const layer = this.above.get(cell.id)?.at(-2);
    return layer ? layer.words || "Background" : "";
  }
  /** Something that holds only words, or nothing, is a box. */
  private holdsBoxes({ id }: Cell): boolean {
    return (this.children.get(id) ?? []).some((child) => child.kind === "box" && !this.partOf.has(child.id) && (!isText(child.style) || this.children.has(child.id)) && !isLine(child.style));
  }

  /** Tables, classes and lists: what is in them becomes rows. One that holds boxes of its own is a set of lanes instead. */
  private readTable(cell: Cell): void {
    const isTable = cell.style["shape"] === "table";
    if (!isTable && cell.style["childLayout"] !== "stackLayout") return;
    const inside = (this.children.get(cell.id) ?? []).filter(({ kind }) => kind === "box");
    const parts = (row: Cell): Cell[] => (this.children.get(row.id) ?? []).filter(({ kind }) => kind === "box");
    const isRow = (row: Cell): boolean => (isTable ? parts(row).every((part) => !isLane(part.style) && !this.children.has(part.id)) : (isText(row.style) || isLine(row.style)) && !this.children.has(row.id));
    if (!inside.length || !inside.every(isRow)) return;
    const rows: string[] = [];
    for (const row of inside) {
      const words = [row, ...parts(row)].map((part) => part.words).filter(Boolean).join(" ");
      if (words) rows.push(words);
      for (const part of [row, ...parts(row)]) this.partOf.set(part.id, { owner: cell.id, row: words });
    }
    this.rows.set(cell.id, rows);
  }

  /** Words that were typed beside a shape without any: on it, or right under a picture. */
  private readCaptions(solid: Cell[], texts: Cell[], places: ReturnType<typeof placesOf>): void {
    const silent = solid.filter((cell) => !cell.words && !this.children.get(cell.id)?.some(({ style, kind }) => kind === "box" && !isText(style)) && !this.rows.has(cell.id));
    if (silent.length * texts.length > MOST_PLACED ** 2) return;
    for (const text of texts) {
      const place = places.get(text.id)!;
      const middle = { x: place.x + place.width / 2, y: place.y + place.height / 2 };
      const owner = silent.filter((cell) => !this.captions.has(cell.id)).find((cell) => {
        const { x, y, width, height } = places.get(cell.id)!;
        const isBelow = isPicture(cell.style) && place.y >= y + height - 5 && place.y <= y + height + CAPTION_GAP;
        return middle.x > x && middle.x < x + width && ((middle.y > y && middle.y < y + height) || isBelow);
      });
      if (!owner || !text.words) continue;
      this.captions.set(owner.id, text.words);
      this.partOf.set(text.id, { owner: owner.id });
    }
  }

  /** Many people draw a group as a big box with others on top. Fills `holders` and `containers`, and returns the new groups. */
  private readPositions(solid: Cell[], texts: Cell[], containers: Set<string>, places: ReturnType<typeof placesOf>, holders: Map<string, string>): Set<string> {
    const found = new Set<string>();
    if (solid.length > MOST_PLACED) {
      this.problems.push("There are too many boxes to see which ones only lie on top of another.");
      return found;
    }
    const groupOf = (cell: Cell): string => this.above.get(cell.id)?.find(({ id }) => containers.has(id))?.id ?? "";
    const own = new Map([...solid, ...texts].map((cell) => [cell.id, groupOf(cell)]));
    const outer = solid.filter((cell) => !isPicture(cell.style) && !this.rows.has(cell.id)).sort((a, b) => areaOf(places.get(a.id)!) - areaOf(places.get(b.id)!));
    // A number or a small picture on a box is a part of it, and does not make it a group.
    const isBadge = (cell: Cell): boolean => this.wordsOf(cell).length < 3;
    const under = (cell: Cell): Cell | undefined => outer.find((other) => other !== cell && own.get(other.id) === own.get(cell.id) && isInside(places.get(cell.id)!, places.get(other.id)!));
    const pairs = solid.map((cell) => [cell, under(cell)] as const);
    for (const [cell, holder] of pairs) {
      if (!holder || containers.has(holder.id) || (isBadge(cell) && !containers.has(cell.id))) continue;
      containers.add(holder.id);
      found.add(holder.id);
    }
    for (const [cell, holder] of [...pairs, ...texts.map((text) => [text, under(text)] as const)]) if (holder && containers.has(holder.id)) holders.set(cell.id, holder.id);
    return found;
  }
}
