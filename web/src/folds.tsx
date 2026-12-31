import { useMemo, useState } from "react";
import { ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import type { TreeItem } from "./tree";

/** One answer for all folders, and the folders that differ from it. A folder that appears later follows the rest. */
interface State {
  open: boolean;
  except: ReadonlySet<string>;
}
export interface Folds {
  isOpen: (folder: string) => boolean;
  set: (folder: string, open: boolean) => void;
  setAll: (open: boolean) => void;
}

export function useFolds(): Folds {
  const [state, change] = useState<State>({ open: true, except: new Set() });
  return useMemo(() => {
    const isOpen = (folder: string) => state.open !== state.except.has(folder);
    return {
      isOpen,
      set: (folder, open) => change((now) => {
        const differs = open !== now.open;
        if (differs === now.except.has(folder)) return now;
        const except = new Set(now.except);
        if (differs) except.add(folder);
        else except.delete(folder);
        return { open: now.open, except };
      }),
      setAll: (open) => change({ open, except: new Set() }),
    };
  }, [state]);
}

/** Collapses while anything is open, so one click always tidies the library. */
export function FoldAll({ items, folds }: { items: TreeItem[]; folds: Folds }) {
  const folders = items.filter((item) => item.children.length);
  if (!folders.length) return null;
  const open = folders.some((item) => folds.isOpen(item.folder));
  const label = open ? "Collapse all folders" : "Expand all folders";
  return (
    <button aria-label={label} title={label} onClick={() => folds.setAll(!open)}>
      {open ? <ChevronsDownUp /> : <ChevronsUpDown />}
    </button>
  );
}
