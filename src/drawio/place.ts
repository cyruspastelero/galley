import type { Cell, Point, Rect } from "./cells.js";

/** From this far, an arrow looks attached although it is not. */
const NEAR = 20;

/** Where every cell is on the page. `parentOf` leaves out circles. */
export function placesOf(cells: Iterable<Cell>, parentOf: (cell: Cell) => Cell | undefined): Map<string, Rect> {
  const places = new Map<string, Rect>();
  const place = (cell: Cell): Rect => {
    const known = places.get(cell.id);
    if (known) return known;
    const above = parentOf(cell);
    const around = above ? place(above) : { x: 0, y: 0, width: 0, height: 0 };
    const { x, y, width, height } = cell.place;
    const isPart = cell.isRelative && cell.kind === "box";
    const found = { x: around.x + (isPart ? x * around.width : x), y: around.y + (isPart ? y * around.height : y), width, height };
    places.set(cell.id, found);
    return found;
  };
  for (const cell of cells) place(cell);
  return places;
}

export const areaOf = ({ width, height }: Rect): number => width * height;

export function isInside(inner: Rect, outer: Rect): boolean {
  const isWithin = inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
  return isWithin && areaOf(inner) > 0 && areaOf(inner) < areaOf(outer);
}

function distance({ x, y }: Point, { x: left, y: top, width, height }: Rect): number {
  return Math.hypot(Math.max(left - x, 0, x - left - width), Math.max(top - y, 0, y - top - height));
}

/** The box that a loose end of an arrow touches, or all but touches. The smallest one, when it is in several. */
export function nearest(point: Point, boxes: readonly { id: string; place: Rect }[]): string | null {
  let best: { id: string; far: number; area: number } | null = null;
  for (const { id, place } of boxes) {
    // Most boxes are far away, and a file can have thousands.
    if (point.x < place.x - NEAR || point.x > place.x + place.width + NEAR || point.y < place.y - NEAR || point.y > place.y + place.height + NEAR) continue;
    const [far, area] = [distance(point, place), areaOf(place)];
    if (far <= NEAR && area > 0 && (!best || far < best.far || (far === best.far && area < best.area))) best = { id, far, area };
  }
  return best?.id ?? null;
}
