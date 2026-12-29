import { useCallback, useEffect, useRef, useState } from "react";
import type { DocEvent, DocSummary } from "../../src/core/types";
import { arrived, askToLeave, isHeld, onceFree } from "./address";
import { api, connect, type State } from "./api";
import { firstDoc, lastChoice, mirrorApi, type Mirror } from "./mirror";
import { link, route } from "./model";
import { draftGoesAlong, sessionFor } from "./proof";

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
  const [mirror, setMirror] = useState<Mirror | null>(null);
  const [offline, setOffline] = useState(false);
  const [revision, setRevision] = useState(0);
  const [path, setPath] = useState(() => route(location.hash));
  const sequence = useRef(0);
  const sync = useCallback(async (event?: DocEvent) => {
    // File changes must survive a newer, unrelated tree refresh.
    if (event?.path === route(location.hash)) setRevision((r) => r + 1);
    const id = ++sequence.current;
    const [info, tree, copy] = await Promise.all([api.state(), api.tree(), mirrorApi.read()]);
    if (sequence.current !== id) return;
    setState(info);
    setDocs(tree.docs);
    setMirror(copy.mirror);
    const current = route(location.hash);
    const first = firstDoc(lastChoice(info.root)?.view ?? "mine", tree.docs, copy.mirror);
    if (!current && first) history.replaceState(null, "", link(first));
    setPath((shown) => (isHeld() ? shown : route(location.hash)));
    if (!event || !current) setRevision((r) => r + 1);
  }, []);
  useEffect(() => {
    function navigate() {
      const next = route(location.hash) || docs[0]?.path || "";
      if (next !== path && isHeld()) return askToLeave(link(path));
      if (!isHeld()) arrived();
      setPath(next);
    }
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, [docs, path]);
  useEffect(() => {
    void sync().catch(() => setOffline(true));
    return connect(sync, setOffline);
  }, [sync]);
  function complete(next: string) {
    onceFree(() => {
      history.replaceState(null, "", link(next));
      setPath(next);
      void sync().catch(() => setOffline(true));
    });
  }
  const refresh = () => sync().catch(() => setOffline(true));
  /** Goes along when the doc at `from` has moved. Its new place is a guess, so it falls back to the first doc. */
  async function follow(from: string, to: string) {
    const { docs } = await api.tree();
    const exists = (path: string) => docs.some((doc) => doc.path === path);
    if (exists(from)) return;
    if (state && exists(to)) draftGoesAlong(sessionFor(state.root, from), sessionFor(state.root, to));
    complete(exists(to) ? to : "");
  }
  return { state, docs, mirror, path, revision, offline, complete, refresh, follow };
}
