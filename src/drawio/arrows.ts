import type { Cell, Point, Rect } from "./cells.js";
import { nearest } from "./place.js";
import type { PageReader } from "./read.js";
import type { Arrow, DrawioPage } from "./types.js";

/** How data models show how many. */
const MARKS: Record<string, string> = {
  ERone: "one",
  ERmandOne: "exactly one",
  ERmany: "many",
  ERoneToMany: "one or more",
  ERzeroToOne: "zero or one",
  ERzeroToMany: "zero or more",
};
/** Heads that only say which way. Any other one, such as a cross or a diamond, says more than a Mermaid arrow can. */
const ORDINARY = /^(?:classic|block|open|async|openAsync|classicThin|blockThin|openThin)$/;
interface End {
  box: string | null;
  row?: string;
  near?: string;
}

export function readArrows(reader: PageReader, places: ReadonlyMap<string, Rect>, containers: ReadonlySet<string>): Pick<DrawioPage, "arrows" | "flow"> {
  const listed = [...reader.listed()].map(([cell, id]) => ({ id, place: places.get(cell)!, isGroup: containers.has(cell) }));
  const boxes = listed.filter(({ isGroup }) => !isGroup);
  const groups = listed.filter(({ isGroup }) => isGroup);
  const placeOf = new Map(listed.map(({ id, place }) => [id, place]));
  const problems = { loose: 0, missing: 0, unknown: 0, alone: 0 };
  const direction = { right: 0, down: 0 };

  const endOf = (arrow: Cell, attached: string, point: Point | null): End => {
    const box = attached ? reader.boxOf(attached) : null;
    if (box) return { box: box.id, ...(box.row ? { row: box.row } : {}) };
    if (attached) problems[reader.cells.has(attached) ? "unknown" : "missing"] += 1;
    if (!point) return { box: null };
    const parent = reader.parentOf(arrow);
    const around = parent ? places.get(parent.id) : undefined;
    const spot = { x: point.x + (around?.x ?? 0), y: point.y + (around?.y ?? 0) };
    const near = nearest(spot, boxes) ?? nearest(spot, groups);
    return { box: null, ...(near ? { near } : {}) };
  };

  const arrows: Arrow[] = [];
  for (const cell of reader.cells.values()) {
    if (cell.kind !== "arrow") continue;
    const words = [cell.words, ...reader.labelsOn(cell)].filter(Boolean).join(" ");
    let [from, to] = [endOf(cell, cell.source, cell.start), endOf(cell, cell.target, cell.end)];
    let [startHead, endHead] = [cell.style["startArrow"] ?? "none", cell.style["endArrow"] ?? "classic"];
    if (!from.box && !to.box && !from.near && !to.near && !words) {
      problems.alone += 1;
      continue;
    }
    const hasMarks = Object.hasOwn(MARKS, startHead) || Object.hasOwn(MARKS, endHead);
    if (!hasMarks && isHead(startHead) && !isHead(endHead)) [from, to, startHead, endHead] = [to, from, endHead, startHead];
    const special = hasMarks ? [] : [startHead, endHead].filter((head) => isHead(head) && !ORDINARY.test(head));
    if (!from.box || !to.box) problems.loose += 1;
    const ends = [from, to].map(({ box, near }) => placeOf.get(box ?? near ?? ""));
    if (ends[0] && ends[1]) {
      const [across, down] = [ends[1].x + ends[1].width / 2 - ends[0].x - ends[0].width / 2, ends[1].y + ends[1].height / 2 - ends[0].y - ends[0].height / 2];
      direction[Math.abs(across) > Math.abs(down) ? "right" : "down"] += 1;
    }
    arrows.push({
      from: from.box,
      to: to.box,
      words,
      line: cell.style["dashed"] === "1" ? "dashed" : "solid",
      heads: hasMarks || (!isHead(startHead) && !isHead(endHead)) ? "none" : isHead(startHead) ? "both" : "end",
      ...(from.near ? { nearFrom: from.near } : {}),
      ...(to.near ? { nearTo: to.near } : {}),
      ...(from.row ? { fromRow: from.row } : {}),
      ...(to.row ? { toRow: to.row } : {}),
      ...(hasMarks ? { marks: `${markOf(startHead)} to ${markOf(endHead)}` } : {}),
      ...(special.length ? { ends: special.join(" and ") } : {}),
      ...reader.hidden(cell),
    });
  }
  reader.count(problems.missing, "arrow end leads to a part that is not in the file", "arrow ends lead to parts that are not in the file");
  reader.count(problems.unknown, "arrow end is attached to something that is not a box, such as another arrow", "arrow ends are attached to something that is not a box, such as another arrow");
  reader.count(problems.loose, "arrow is not attached to a box at both ends. Check it in the picture", "arrows are not attached to a box at both ends. Check them in the picture");
  reader.count(problems.alone, "line without words touches no box", "lines without words touch no box");
  return { arrows, flow: direction.right > direction.down ? "right" : "down" };
}

const isHead = (head: string): boolean => head !== "none" && head !== "";
const markOf = (head: string): string => (Object.hasOwn(MARKS, head) ? MARKS[head]! : "unmarked");
