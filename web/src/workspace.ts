import { useCallback, useEffect, useRef, useState } from "react";
import type { Arrangement } from "../../src/core/arrange";
import type { DocEvent, DocSummary } from "../../src/core/types";
import { arrived, askToLeave, isHeld, onceFree } from "./address";
import { api, connect, type State } from "./api";
import { useActivity } from "./live";
import { docsIn, firstDoc, lastChoice, mirrorApi, type Mirror } from "./mirror";
import { link, route } from "./model";
import { carry, noteCopy } from "./proof";
import { findOpen, type Known } from "./whereabouts";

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

const MOVE_WAIT_MS = 400;

export function useWorkspace() {
  const [state, setState] = useState<State>();
  const [docs, setDocs] = useState<DocSummary[]>([]);
  const [arranged, setArranged] = useState<Arrangement>({});
  const [mirror, setMirror] = useState<Mirror | null>(null);
  const [offline, setOffline] = useState(false);
  const { activity, update } = useActivity();
  const [progress, setProgress] = useState<DocEvent["progress"]>(null);
  const [revision, setRevision] = useState(0);
  const [path, setPath] = useState(() => route(location.hash));
  /** The open doc, when its page is not in Confluence any more. */
  const [gone, setGone] = useState("");
  /** Where the open doc is now, while the reader is held at its old place. */
  const [movedTo, setMovedTo] = useState("");
  /** Why old versions cannot be kept. Told once, though the server says it to every new connection. */
  const [problem, setProblem] = useState("");
  const isTold = useRef(false);
  /** The request that runs, and the one that waits for it. */
  const running = useRef<Promise<void>>(undefined);
  const queued = useRef<{ isFull: boolean; done: Promise<void> }>(undefined);
  const looksAgain = useRef(false);
  const last = useRef<Known>({ pageIds: {}, isCopied: true, waiting: "" });
  const sync = useCallback((event?: DocEvent): Promise<void> => {
    if (event) update(event);
    if (event?.type === "activity") return Promise.resolve();
    if (event?.type === "progress") {
      setProgress(event.progress);
      return Promise.resolve();
    }
    if (event?.type === "history") {
      if (!isTold.current) setProblem(event.message ?? "");
      isTold.current = true;
      return Promise.resolve();
    }
    // File changes must survive a newer, unrelated tree refresh. A file that is gone may only have moved: see below.
    if (event && event.path === route(location.hash)) {
      if (event.type === "removed") last.current = { ...last.current, waiting: event.path };
      else setRevision((r) => r + 1);
    }
    return refreshOnce(!event);
  }, [update]);
  /** Hundreds of files can come in at once. One request at a time is enough, and one more after it sees all of them. */
  function refreshOnce(isFull: boolean): Promise<void> {
    if (queued.current) {
      queued.current.isFull ||= isFull;
      return queued.current.done;
    }
    const begin = (isAll: boolean) => {
      const work = look(isAll).finally(() => {
        if (running.current === work) running.current = undefined;
      });
      running.current = work;
      return work;
    };
    if (!running.current) return begin(isFull);
    const done = running.current
      .catch(() => undefined)
      .then(() => {
        const isAll = !!queued.current?.isFull;
        queued.current = undefined;
        return begin(isAll);
      });
    queued.current = { isFull, done };
    return done;
  }
  async function look(isFull: boolean) {
    const [info, tree, copy] = await Promise.all([api.state(), api.tree(), mirrorApi.read()]);
    // The reader did something meanwhile, and this answer may be from before that.
    if (queued.current?.isFull) return;
    if (isHeld()) {
      // The open doc stays where it is until the reader is done with it. Then this looks again, and follows it if it moved.
      setState(info);
      setDocs(tree.docs);
      setArranged(tree.arranged);
      setMirror(copy.mirror);
      const held = route(location.hash);
      const { path: now } = findOpen(held, last.current, tree.docs, copy.mirror);
      setMovedTo(now === held ? "" : now);
      if (!looksAgain.current) onceFree(() => {
        looksAgain.current = false;
        void sync().catch(() => setOffline(true));
      });
      looksAgain.current = true;
      return;
    }
    setMovedTo("");
    const { waiting } = last.current;
    const opened = route(location.hash);
    const { known, moved, path: current, state } = findOpen(opened, last.current, tree.docs, copy.mirror);
    // The file may have gone after this answer was made. Then the next one says where to.
    last.current = { ...known, waiting: known.waiting || (queued.current ? waiting : "") };
    carry(info.root, moved);
    if (copy.mirror) noteCopy(info.root, docsIn("confluence", tree.docs, copy.mirror), known.isCopied && !copy.mirror.isRunning);
    setState(info);
    setDocs(tree.docs);
    setArranged(tree.arranged);
    setMirror(copy.mirror);
    setGone(state === "gone" ? current : "");
    if (current !== opened) history.replaceState(null, "", current ? link(current) : location.pathname + location.search);
    const first = firstDoc(lastChoice(info.root)?.view ?? "mine", tree.docs, copy.mirror);
    if (!current && first) history.replaceState(null, "", link(first));
    setPath(route(location.hash));
    if (state === "waiting" || state === "gone") return;
    if (state === "missing" && waiting === current) {
      // The app may have moved it itself and be about to open it there.
      setTimeout(() => route(location.hash) === current && setRevision((r) => r + 1), MOVE_WAIT_MS);
    } else if (isFull || !current) setRevision((r) => r + 1);
  }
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
  }, [sync]);
  // Wait for the verified workspace ID. If the initial read fails, use the stream to retry.
  const ready = !!state || offline;
  useEffect(() => {
    if (!ready) return;
    return connect(sync, (lost) => {
      if (lost) {
        setProgress(null);
        update();
      }
      setOffline(lost);
    }, state?.workspace);
  }, [sync, ready, state?.workspace, update]);
  function complete(next: string) {
    onceFree(() => {
      history.replaceState(null, "", link(next));
      setPath(next);
      void sync().catch(() => setOffline(true));
    });
  }
  const refresh = () => sync().catch(() => setOffline(true));
  return { state, docs, arranged, mirror, path, revision, offline, progress, activity, gone, movedTo, problem, dismiss: () => setProblem(""), complete, refresh };
}
