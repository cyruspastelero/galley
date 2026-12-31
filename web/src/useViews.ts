import { useEffect, useMemo, useRef, useState } from "react";
import { RequestError } from "./api";
import { useArrange } from "./arrange";
import { confluence, type ImportedFolder } from "./confluence";
import { childFolder, lastChoice, mirrorApi, rememberChoice, viewOf, type Choice, type MirrorConflict, type View } from "./mirror";
import { message } from "./model";
import { saveEverything } from "./proof";
import type { useWorkspace } from "./workspace";

export type MirrorModal = "add" | "connect" | "resolve" | "bulk" | "sync-folder" | "bulk-originals" | "added";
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
  code?: string;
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
  const { mirror, path, docs, arranged } = workspace;
  const arrange = useArrange(workspace, notify);
  const { view, pick } = useChoice(workspace.state?.root ?? "", path, viewOf(path, mirror));
  const [destination, revealInTree] = useState<{ path: string }>();
  const [progress, setProgress] = useState<"" | "start" | "sync" | "copy">("");
  // The server can queue an off request behind the sync that is already in flight.
  const [stopping, setStopping] = useState(false);
  const running = stopping || progress === "start" || progress === "sync" || !!mirror?.isRunning || !!workspace.progress;
  const canToggle = mirror?.isSynced ? !stopping : !running && !progress;
  const [failure, setFailure] = useState<Failure>();
  const [target, setTarget] = useState<MirrorConflict>();
  const [bulkFolder, selectFolder] = useState("");
  const [originalsFolder, selectOriginalsFolder] = useState("");
  const isLocalFolder = (folder: string) =>
    folder.endsWith("/") && viewOf(folder, mirror) === "mine" && docs.some((doc) => doc.path.startsWith(folder));
  const [imports, setImports] = useState<ImportedFolder[]>([]);
  const [importError, setImportError] = useState("");
  const [selectedImport, selectImport] = useState<ImportedFolder>();
  const [refresh, setRefresh] = useState(0);
  const reloadImports = () => setRefresh((previous) => previous + 1);
  const root = workspace.state?.root;
  useEffect(() => {
    if (!root) return;
    let active = true;
    confluence.importedFolders().then(
      ({ folders }) => {
        if (!active) return;
        setImports(folders);
        setImportError("");
      },
      (error) => { if (active) setImportError(message(error)); },
    );
    return () => { active = false; };
  }, [root, refresh]);
  const connected = useRef<{ next: () => void; isAnother: boolean; site?: string }>(undefined);
  const lastSyncedAt = mirror?.lastSyncedAt ?? null;

  /** `isAnother` keeps the form open while a site is connected already, to add one. */
  function connectThen(next: () => void, isAnother = false, site?: string) {
    connected.current = { next, isAnother, site };
    show("connect");
  }

  async function run(kind: typeof progress | "off", work: () => Promise<unknown>, again?: () => void) {
    if (kind === "off") setStopping(true);
    else {
      if (progress || (kind !== "copy" && running)) return;
      setProgress(kind);
    }
    setFailure(undefined);
    try {
      if (kind !== "off") await saveEverything(workspace.state?.root ?? "");
      await work();
    } catch (reason) {
      const code = reason instanceof RequestError ? reason.code : undefined;
      const needsConnection = code === "not-connected";
      if (needsConnection && again) connectThen(again);
      else if (kind !== "copy") setFailure({ text: message(reason), code, after: lastSyncedAt });
      if (!needsConnection && (kind === "copy" || view !== "confluence" || !isLibraryOpen)) notify(message(reason));
    } finally {
      await workspace.refresh();
      if (kind === "off") setStopping(false);
      else setProgress("");
    }
  }

  function start(site?: string) {
    void run("start", () => mirrorApi.start(site), () => start(site));
  }
  const sync = () => void run("sync", mirrorApi.sync);

  return {
    mirror,
    view,
    /** Where the open doc is, whatever the library shows. */
    place: viewOf(path, mirror),
    docs,
    arranged,
    arrange,
    starting: progress === "start",
    progress: workspace.progress,
    running,
    canToggle,
    busy: !!progress,
    failure: failure?.after === lastSyncedAt ? failure : undefined,
    target,
    showView: (next: View) => pick({ view: next, path }),
    destination,
    /** Even when that doc is already open, its view must show. */
    select: (next: string, from?: "go-to") => {
      if (from === "go-to") revealInTree({ path: next });
      if (next === path) pick({ view: viewOf(next, mirror), path });
    },
    start,
    sync,
    bulkFolder,
    originalsFolder,
    isLocalFolder,
    bulkOriginals: (folder: string) => {
      if (running || !isLocalFolder(folder)) return;
      selectOriginalsFolder(folder);
      show("bulk-originals");
    },
    imports,
    importError,
    reloadImports,
    selectedImport,
    syncFolder: (folder: ImportedFolder) => {
      if (running) return;
      selectImport(folder);
      show("sync-folder");
    },
    bulk: (folder = "") => {
      if (running || !mirror?.isSynced) return;
      selectFolder(folder);
      show("bulk");
    },
    toggle: () => {
      if (!mirror || !canToggle) return;
      const next = !mirror.isSynced;
      void run(next ? "sync" : "off", () => mirrorApi.setSynced(next));
    },
    connectThen,
    connectAnother: () => connectThen(() => notify("Connected"), true),
    isAddingSite: () => !!connected.current?.isAnother,
    wantedSite: () => connected.current?.site,
    connected: () => {
      show(undefined);
      if (!connected.current?.isAnother) reveal();
      connected.current?.next();
    },
    askResolve: (conflict: MirrorConflict) => {
      setTarget(conflict);
      show("resolve");
    },
    resolve: async (conflict: MirrorConflict) => {
      await saveEverything(workspace.state?.root ?? "");
      await mirrorApi.resolve(conflict.path);
      await workspace.refresh();
    },
    putBack: async (conflict: MirrorConflict) => {
      await saveEverything(workspace.state?.root ?? "");
      await mirrorApi.putBack(conflict.path);
      await workspace.refresh();
      selectFolder(childFolder(conflict.path));
      show("added");
    },
    add: async (under: string | null, underId?: string) => {
      await saveEverything(workspace.state?.root ?? "");
      const added = await mirrorApi.add(path, under, underId);
      if (mirror?.isSynced) {
        selectFolder(added.path.replace(/\.md$/i, ""));
        review();
      }
      workspace.complete(added.path);
    },
    copy: () =>
      void run("copy", async () => {
        const { path: copy, leftOut } = await mirrorApi.copy(path);
        workspace.complete(copy);
        const parts = leftOut === 1 ? "1 part is" : leftOut + " parts are";
        notify("Copied to My docs" + (leftOut ? `. ${parts} only on the Confluence page.` : ""));
      }),
  };
}

export type Views = ReturnType<typeof useViews>;
