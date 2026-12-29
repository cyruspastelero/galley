import type { DocSummary } from "../../src/core/types";
import { moves, type Mirror } from "./mirror";

/** What the last answer from the server said. */
export interface Known {
  pageIds: Record<string, string>;
  /** Whether the first copy of the space was complete. */
  isCopied: boolean;
  /** An open doc whose file went away, and nobody knows yet where to. */
  waiting: string;
}
interface Whereabouts {
  known: Known;
  moved: [from: string, to: string][];
  /** The doc to show now. Empty for the first one. */
  path: string;
  /** "gone" when its page is not in Confluence any more, "waiting" when a running sync may still say where it went. */
  state: "here" | "missing" | "waiting" | "gone";
}

/** Finds the open doc again after files came, went or moved. */
export function findOpen(opened: string, before: Known, docs: DocSummary[], mirror: Mirror | null): Whereabouts {
  const pageIds = mirror?.pageIds ?? {};
  const moved = moves(before.pageIds, pageIds);
  const isRunning = !!mirror?.isRunning;
  const isCopied = !!mirror?.lastSyncedAt;
  const exists = (path: string) => docs.some((doc) => doc.path === path);

  let path = moved.find(([from]) => from === opened)?.[1] ?? opened;
  let state: Whereabouts["state"] = "here";
  if (path === opened && opened && !opened.endsWith("/") && !exists(opened)) {
    if (isRunning) state = "waiting";
    else if (mirror && isCopied && !before.isCopied) {
      // The first copy takes in docs that were pages already.
      const inside = mirror.folder + "/" + opened;
      path = exists(inside) ? inside : "";
    } else {
      const wasDeletedHere = !!mirror?.changes.some((change) => change.path === opened && change.kind === "deleted");
      state = opened in before.pageIds && !wasDeletedHere && mirror?.errorCode !== "missing" ? "gone" : "missing";
    }
  }
  const left = new Set(moved.map(([from]) => from));
  const kept = Object.entries(before.pageIds).filter(([from]) => !left.has(from) && (isRunning || (state === "gone" && from === opened)));
  const known = { pageIds: { ...Object.fromEntries(kept), ...pageIds }, isCopied, waiting: state === "waiting" ? opened : "" };
  return { known, moved, path, state };
}
