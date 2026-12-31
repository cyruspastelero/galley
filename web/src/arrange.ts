import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { folderAround, folderUnder, pathAfter } from "../../src/core/arrange";
import { api } from "./api";
import type { Folds } from "./folds";
import { message } from "./model";
import { carry, saveEverything } from "./proof";
import type { TreeItem } from "./tree";
import type { useWorkspace } from "./workspace";

/** Puts an item in a folder. `order` is what that folder shows after it, with the item under its old path. */
export type Arrange = (item: string, into: string, order: string[]) => Promise<string | undefined>;
type Side = "before" | "after" | "inside";

export const keyOf = (item: TreeItem) => (item.page ? item.path : item.folder);
const insideOf = (item: TreeItem) => item.folder || folderUnder(item.path);

interface Place {
  item: TreeItem;
  siblings: TreeItem[];
  into: string;
  /** The item this one is under. */
  above?: string;
}

function placesIn(items: TreeItem[], into = "", above?: string, places = new Map<string, Place>()) {
  for (const item of items) {
    places.set(keyOf(item), { item, siblings: items, into, above });
    placesIn(item.children, item.folder, keyOf(item), places);
  }
  return places;
}

/** An index page beside a page of the same name shows inside the folder, so its path does not say where it is. */
const canMove = ({ item, into }: Place) => folderAround(keyOf(item)) === into;

export function useArrange(workspace: ReturnType<typeof useWorkspace>, notify: (text: string) => void): Arrange {
  const busy = useRef(false);
  return async (item, into, order) => {
    const root = workspace.state?.root;
    if (!root || busy.current) return undefined;
    busy.current = true;
    try {
      const affected = (path: string) => pathAfter(path, item, "") !== path;
      await saveEverything(root);
      const { path: to } = await api.arrange(item, into, order);
      if (to !== item) carry(root, workspace.docs.filter(({ path }) => affected(path)).map(({ path }) => [path, pathAfter(path, item, to)]));
      const open = pathAfter(workspace.path, item, to);
      if (open !== workspace.path) workspace.complete(open);
      else await workspace.refresh();
      return to;
    } catch (reason) {
      notify(message(reason));
      await workspace.refresh();
      return undefined;
    } finally {
      busy.current = false;
    }
  };
}

/** Dragging and Alt with the arrow keys, for every row of one tree. Without `arrange` the rows stay where they are. */
export function useArranging(items: TreeItem[], folds: Folds, arrange?: Arrange) {
  const places = useMemo(() => placesIn(items), [items]);
  const dragged = useRef<string>(undefined);
  const [target, aim] = useState<{ key: string; side: Side }>();
  const list = useRef<HTMLDivElement>(null);
  const focused = useRef<string>(undefined);
  useLayoutEffect(() => {
    // React moves the row, and the browser takes the focus away from it.
    const key = focused.current;
    if (!key || !places.has(key)) return;
    focused.current = undefined;
    [...(list.current?.querySelectorAll<HTMLElement>("[data-item]") ?? [])]
      .find((row) => row.dataset.item === key)?.querySelector<HTMLElement>("a, button")?.focus();
  }, [places]);

  async function put(key: string, to: Place, side: Side, keepFocus = false) {
    if (!arrange) return;
    const inside = side === "inside";
    const order = (inside ? to.item.children : to.siblings).map(keyOf).filter((other) => other !== key);
    order.splice(inside ? order.length : order.indexOf(keyOf(to.item)) + Number(side === "after"), 0, key);
    const into = inside ? insideOf(to.item) : to.into;
    if (inside) folds.set(into, true);
    // An item that stays in its folder keeps its path, so the row to focus is known before the answer.
    if (keepFocus) focused.current = into + key.slice(folderAround(key).length);
    if (!(await arrange(key, into, order))) focused.current = undefined;
  }

  function sideAt(event: React.DragEvent, key: string): Side | undefined {
    const from = dragged.current;
    const place = places.get(key);
    if (!from || !place || key === from || key.startsWith(folderUnder(from)) || place.into.startsWith(folderUnder(from))) return undefined;
    const { top, height } = event.currentTarget.getBoundingClientRect();
    const at = (event.clientY - top) / height;
    if (at < 0.25) return "before";
    // Below an open folder comes its first item, so a line there would point at the wrong place.
    if (at > 0.75 && !(place.item.children.length && folds.isOpen(place.item.folder))) return "after";
    return "inside";
  }

  function step(key: string, arrow: string) {
    const place = places.get(key)!;
    const index = place.siblings.indexOf(place.item);
    const near = (offset: number) => {
      const other = place.siblings[index + offset];
      return other && places.get(keyOf(other));
    };
    const [to, side]: [Place | undefined, Side] =
      arrow === "ArrowUp" ? [near(-1), "before"]
      : arrow === "ArrowDown" ? [near(1), "after"]
      : arrow === "ArrowRight" ? [near(-1), "inside"]
      : [place.above === undefined ? undefined : places.get(place.above), "after"];
    if (to) void put(key, to, side, true);
  }

  function row(item: TreeItem) {
    const key = keyOf(item);
    const place = places.get(key);
    if (!arrange || !place || !canMove(place)) return {};
    return {
      "data-item": key,
      "data-drop": target?.key === key ? target.side : undefined,
      draggable: true,
      onDragStart: (event: React.DragEvent) => {
        dragged.current = key;
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", key);
      },
      onDragOver: (event: React.DragEvent) => {
        const side = sideAt(event, key);
        if (target?.key !== key || target.side !== side) aim(side && { key, side });
        if (!side) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      },
      onDrop: (event: React.DragEvent) => {
        const side = sideAt(event, key);
        const from = dragged.current;
        aim(undefined);
        if (!side || !from) return;
        event.preventDefault();
        void put(from, place, side);
      },
      onDragEnd: () => {
        dragged.current = undefined;
        aim(undefined);
      },
      onKeyDown: (event: React.KeyboardEvent) => {
        if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || !/^Arrow(Up|Down|Left|Right)$/.test(event.key)) return;
        event.preventDefault();
        step(key, event.key);
      },
    };
  }
  return { row, list };
}
