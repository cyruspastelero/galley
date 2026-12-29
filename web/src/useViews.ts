import { useEffect, useMemo, useRef, useState } from "react";
import { RequestError } from "./api";
import { lastChoice, mirrorApi, rememberChoice, viewOf, type Choice, type MirrorConflict, type View } from "./mirror";
import { message } from "./model";
import { saveEverything } from "./proof";
import type { useWorkspace } from "./workspace";

export type MirrorModal = "add" | "connect" | "resolve";
interface Tools {
  notify: (text: string) => void;
  show: (modal: MirrorModal | undefined) => void;
  /** Whether the library is on screen, so a problem can show there. */
  isLibraryOpen: boolean;
  reveal: () => void;
  /** Opens the plan once the reader is at the doc that moved. */
  review: () => void;
}
interface Failure {
  text: string;
  needsConnection: boolean;
  /** The sync it belongs to. A later one that worked makes it old news. */
  after: string | null;
}

/** The view follows the open doc, until the reader picks the other one. */
function useChoice(root: string, path: string, home: View) {
  const saved = useMemo(() => (root ? lastChoice(root) : undefined), [root]);
  const [picked, pick] = useState<Choice>();
  const choice = picked ?? saved;
  const view = choice && (choice.path === path || !path) ? choice.view : home;
  useEffect(() => {
    if (!root || !path) return;
    // The reader may have picked a view since this was drawn, and that one counts.
    pick((current) => (current?.path === path ? current : { view, path }));
    rememberChoice(root, { view, path });
  }, [root, path, view]);
  return { view, pick };
}

export function useViews(workspace: ReturnType<typeof useWorkspace>, { notify, show, review, reveal, isLibraryOpen }: Tools) {
  const { mirror, path, docs } = workspace;
  const { view, pick } = useChoice(workspace.state?.root ?? "", path, viewOf(path, mirror));
  const [progress, setProgress] = useState<"" | "start" | "sync" | "off" | "copy">("");
  const [failure, setFailure] = useState<Failure>();
  const [target, setTarget] = useState<MirrorConflict>();
  const connected = useRef<() => void>(undefined);
  const lastSyncedAt = mirror?.lastSyncedAt ?? null;

  function connectThen(next: () => void) {
    connected.current = next;
    show("connect");
  }

  async function run(kind: typeof progress, work: () => Promise<unknown>) {
    if (progress) return;
    setProgress(kind);
    setFailure(undefined);
    try {
      if (kind !== "off") await saveEverything();
      await work();
    } catch (reason) {
      const needsConnection = reason instanceof RequestError && reason.code === "not-connected";
      if (needsConnection && kind === "start") connectThen(start);
      else if (kind !== "copy") setFailure({ text: message(reason), needsConnection, after: lastSyncedAt });
      if (!needsConnection && (kind === "copy" || view !== "confluence" || !isLibraryOpen)) notify(message(reason));
    } finally {
      await workspace.refresh();
      setProgress("");
    }
  }

  function start() {
    void run("start", async () => {
      const { mirror } = await mirrorApi.start();
      await workspace.refresh();
      // The open doc may be one that already was a page, and those move into the mirror.
      if (path) await workspace.follow(path, mirror.folder + "/" + path);
    });
  }
  const sync = () => void run("sync", mirrorApi.sync);

  return {
    mirror,
    view,
    /** Where the open doc is, whatever the library shows. */
    place: viewOf(path, mirror),
    docs,
    starting: progress === "start",
    running: progress === "start" || progress === "sync" || !!mirror?.isRunning,
    busy: !!progress,
    failure: failure?.after === lastSyncedAt ? failure : undefined,
    target,
    showView: (next: View) => pick({ view: next, path }),
    /** Even when that doc is already open, its view must show. */
    select: (next: string) => {
      if (next === path) pick({ view: viewOf(next, mirror), path });
    },
    start,
    sync,
    toggle: () => {
      if (!mirror) return;
      const next = !mirror.isSynced;
      void run(next ? "sync" : "off", () => mirrorApi.setSynced(next));
    },
    connectThen,
    connected: () => {
      show(undefined);
      reveal();
      connected.current?.();
    },
    askResolve: (conflict: MirrorConflict) => {
      setTarget(conflict);
      show("resolve");
    },
    resolve: async (conflict: MirrorConflict) => {
      await saveEverything();
      await mirrorApi.resolve(conflict.path);
      await workspace.refresh();
    },
    add: async (under: string | null) => {
      await saveEverything();
      const added = await mirrorApi.add(path, under);
      if (mirror?.isSynced) review();
      workspace.complete(added.path);
    },
    copy: () =>
      void run("copy", async () => {
        const copied = await mirrorApi.copy(path);
        workspace.complete(copied.path);
        notify("Copied to My docs");
      }),
  };
}

export type Views = ReturnType<typeof useViews>;
