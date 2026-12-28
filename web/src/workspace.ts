import { useCallback, useEffect, useRef, useState } from "react";
import type { DocEvent, DocSummary } from "../../src/core/types";
import { api, connect, type State } from "./api";
import { link, route } from "./model";

export function useMedia(query: string) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const update = () => setMatches(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return matches;
}

export function useTheme() {
  const system = useMedia("(prefers-color-scheme: dark)");
  const [choice, setChoice] = useState(() => {
    try {
      return localStorage.getItem("galley-theme");
    } catch {
      return null;
    }
  });
  const dark = choice ? choice === "dark" : system;
  function toggle() {
    const next = dark ? "light" : "dark";
    setChoice(next);
    try {
      localStorage.setItem("galley-theme", next);
    } catch {
      /* The theme still applies for this session. */
    }
  }
  return { dark, toggle };
}

export function useWorkspace() {
  const [state, setState] = useState<State>();
  const [docs, setDocs] = useState<DocSummary[]>([]);
  const [offline, setOffline] = useState(false);
  const [revision, setRevision] = useState(0);
  const [path, setPath] = useState(() => route(location.hash));
  const sequence = useRef(0);
  const sync = useCallback(async (event?: DocEvent) => {
    // File changes must survive a newer, unrelated tree refresh.
    if (event?.path === route(location.hash)) setRevision((r) => r + 1);
    const id = ++sequence.current;
    const [info, tree] = await Promise.all([api.state(), api.tree()]);
    if (sequence.current !== id) return;
    setState(info);
    setDocs(tree.docs);
    const current = route(location.hash);
    if (!current && tree.docs[0]) history.replaceState(null, "", link(tree.docs[0].path));
    setPath(route(location.hash));
    if (!event || !current) setRevision((r) => r + 1);
  }, []);
  useEffect(() => {
    function navigate() {
      const current = route(location.hash);
      setPath(current || docs[0]?.path || "");
    }
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, [docs]);
  useEffect(() => {
    void sync().catch(() => setOffline(true));
    return connect(sync, setOffline);
  }, [sync]);
  function complete(next: string) {
    history.replaceState(null, "", link(next));
    setPath(next);
    void sync().catch(() => setOffline(true));
  }
  return { state, docs, path, revision, offline, complete };
}
