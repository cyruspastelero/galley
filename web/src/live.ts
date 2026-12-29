import { useCallback, useEffect, useState } from "react";
import { LIVE_TTL_MS, type LiveEdit } from "../../src/core/live";
import type { DocEvent } from "../../src/core/types";

interface Save {
  path: string;
  expiresAt: number;
}

export interface Activity {
  live: LiveEdit[];
  recent: Save[];
}

const empty: Activity = { live: [], recent: [] };

/** A report and a save are independent. Even an agent working on this line may not be the writer. */
export function useActivity() {
  const [activity, set] = useState(empty);
  const update = useCallback((event?: DocEvent) => {
    if (!event) return set(empty);
    const { path, type } = event;
    if (type === "activity" && event.activity) {
      const now = Date.now();
      const live = event.activity.filter((edit) => edit.expiresAt > now);
      set((state) => ({ ...state, live }));
    } else if (type === "added" || type === "changed" || type === "removed") {
      const save = { path, expiresAt: Date.now() + 60_000 };
      set((state) => {
        const recent = state.recent.filter((entry) => entry.path !== path);
        if (type !== "removed") recent.unshift(save);
        return { live: state.live, recent: recent.slice(0, 4) };
      });
    }
  }, []);
  // Tabs can miss the server's expiry event while the computer sleeps.
  useEffect(() => {
    const entries = [...activity.live, ...activity.recent];
    if (!entries.length) return;
    const next = Math.min(...entries.map((entry) => entry.expiresAt));
    const timer = window.setTimeout(() => {
      const now = Date.now();
      const current = (item: Save) => item.expiresAt > now;
      set(({ live, recent }) => ({ live: live.filter(current), recent: recent.filter(current) }));
    }, Math.min(LIVE_TTL_MS, Math.max(0, next - Date.now())));
    return () => clearTimeout(timer);
  }, [activity]);
  return { activity, update };
}
