import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { CloudDownload, Copy, Plus } from "lucide-react";
import { Dialog, FileDialog, Shortcuts, type Action, type Operation } from "./Dialogs";
import { GoTo } from "./GoTo";
import { rememberKey } from "./access";
import type { State } from "./api";
import { DesktopLibrary, Library } from "./Library";
import { useReaderJump } from "./LibrarySearch";
import { LinkOriginal } from "./LinkOriginal";
import { trashFor } from "./mirror";
import { MirrorModals, ParentField } from "./MirrorDialogs";
import { mirrorActions, mirrorKeys, sendFor } from "./mirrorActions";
import { useOutput } from "./output";
import { Original } from "./Original";
import { Reader } from "./Reader";
import { FolderView } from "./References";
import { BulkOriginals } from "./BulkOriginals";
import { ImportDialog } from "./ImportDialog";
import { PushDialog } from "./Sync";
import { Toolbar } from "./Toolbar";
import { folderOf, link, localLink } from "./model";
import { carry, sessionFor, useProof } from "./proof";
import { HistoryDialog } from "./HistoryDialog";
import { ReplaceDialog, ReplaceNotices } from "./ReplaceDialog";
import { useReplace } from "./useReplace";
import { useViews, type MirrorModal } from "./useViews";
import { useMedia, useTheme, useWorkspace } from "./workspace";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./tokens.css";
import "./style.css";
import "./library.css";
import "./mirror.css";
import "./overlays.css";
import "./replace.css";
import "./history.css";
import "./workspace.css";
import "./document.css";
import "./markup.css";
import "./publish.css";
const Editor = lazy(() => import("./Editor"));

type SyncModal = "import" | "sync-folder" | "push" | "bulk" | "bulk-originals" | "added";
function isSyncModal(modal?: Modal): modal is SyncModal {
  return modal === "import" || modal === "sync-folder" || modal === "push" || modal === "bulk" || modal === "bulk-originals" || modal === "added";
}
type Modal = Operation | MirrorModal | SyncModal | "link-original" | "replace" | "history" | "commands" | "help" | "drawer";

type Session = ReturnType<typeof useProof>;

function useReview({ proof, doc, marks }: Session) {
  const [cursor, edit] = useState<{ line: number }>();
  const [step, setStep] = useState<{ index: number }>();

  function move(delta: number) {
    if (!marks.length) return;
    edit(undefined);
    const previous = step?.index ?? (delta > 0 ? -1 : 0);
    setStep({ index: (previous + delta + marks.length) % marks.length });
  }

  useEffect(() => {
    edit(proof.snapshot().draft ? { line: 1 } : undefined);
  }, [proof]);
  useEffect(() => {
    setStep(undefined);
    document.title = doc ? doc.title + " · Galley" : "Galley";
  }, [doc?.hash, doc?.path]);

  return { cursor, edit, step, move, toggleEdit: () => edit(cursor ? undefined : { line: 1 }) };
}

function useDesk() {
  const workspace = useWorkspace();
  const { state, path, revision } = workspace;
  const root = state?.root ?? "";
  const session = useProof(root, path.endsWith("/") ? "" : path, revision);
  const review = useReview(session);
  const mirror = workspace.mirror;
  const inMirror = mirror && path.startsWith(mirror.folder + "/");
  const output = useOutput(session, root, path, !inMirror || (mirror.isSynced && !mirror.isRunning && !workspace.progress));
  const [modal, show] = useState<Modal>();
  const [hidden, hide] = useState(false);
  const mobile = useMedia("(max-width:759px)");
  const theme = useTheme();
  const next = useRef<Modal>(undefined);
  const visible = !mobile && !hidden;
  const reveal = () => (mobile ? show("drawer") : hide(false));
  const views = useViews(workspace, {
    notify: output.notify,
    show,
    reveal,
    isLibraryOpen: visible || modal === "drawer",
    review: () => {
      next.current = "added";
    },
  });

  // Another doc closes what was open, except the plan that adding a doc leads to. The dialog for a new doc stays, because it
  // isn't about the open one. So do an import and a push: docs come and go during those, and the reader still has to see
  // what happened. A layout effect, so it cannot close a dialog that was opened right after.
  useLayoutEffect(() => {
    const planned = next.current;
    show((open) => planned ?? (open === "new" || isSyncModal(open) ? open : undefined));
    next.current = undefined;
  }, [session.proof]);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme.dark ? "dark" : "light";
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) meta.content = getComputedStyle(root).backgroundColor;
  }, [theme.dark]);

  const replacing = useReplace({ session, page: output.page, views, workspace, isOpen: modal === "replace", show: () => show("replace") });
  const source = views.place === "mine" ? output.page.info?.source : undefined;
  const folder = source ? views.imports.find((item) => item.site === source.site && path.startsWith(item.path + "/")) : undefined;
  const ready = !output.dirty && output.page.ready && !session.loadError;
  const original = source && {
    source,
    folder: folder && { title: folder.title, sync: () => views.syncFolder(folder), busy: views.running },
    update: ready && !source.isReplacing ? () => output.updateOriginal(source) : undefined,
    replace: ready ? () => replacing.original(source) : undefined,
  };

  return {
    ...review,
    ...output,
    replacing,
    original,
    linkOriginal: views.place === "mine" && session.doc && ready && !source ? () => show("link-original") : undefined,
    views,
    workspace,
    session,
    modal,
    show,
    theme,
    mobile,
    visible,
    toggleLibrary: () => (mobile ? show("drawer") : hide(!hidden)),
    reveal,
    close: () => show(undefined),
    create: () => show("new"),
    bring: () => show("import"),
    push: () => { if (!views.running) show("push"); },
    copyLink: state?.workspace ? () => output.copyPlain(localLink(state.workspace!, path), "Local link copied") : undefined,
    help: () => show("help"),
    commands: () => show("commands"),
  };
}

export type Desk = ReturnType<typeof useDesk>;

function paletteActions(desk: Desk) {
  const {
    create,
    help,
    theme,
    session: { doc, marks, proof },
    cursor,
    toggleEdit,
    copyPrimary,
    file,
    dirty,
    show,
    copy,
  } = desk;
  const actions: Action[] = [
    { label: "New document", run: create },
    { label: "Import from Confluence", run: desk.bring },
    ...mirrorActions(desk),
    { label: "Keyboard shortcuts", run: help },
    { label: theme.dark ? "Use light mode" : "Use dark mode", run: theme.toggle },
  ];
  if (doc)
    actions.push(
      { label: cursor ? "Read" : "Edit", run: toggleEdit },
      { label: "Copy for Confluence", run: copyPrimary },
      { label: "Copy file path", run: file },
      ...(desk.copyLink ? [{ label: "Copy local link", run: desk.copyLink }] : []),
      { label: "History", run: () => show("history") },
    );
  if (doc && !dirty)
    actions.push(
      { label: "Rename or move", run: () => show("rename") },
      ...(desk.replacing.start ? [{ label: "Replace with a fresh page…", run: desk.replacing.start }] : []),
      { label: "Move to trash", run: () => show("trash") },
      { label: "Copy Markdown", run: () => copy("markdown") },
      { label: "Copy for Google Docs or Word", run: () => copy("google") },
    );
  if (desk.linkOriginal) actions.push({ label: "Link original…", run: desk.linkOriginal });
  if (desk.original?.folder && !desk.original.folder.busy) actions.push({ label: "Sync folder", run: desk.original.folder.sync });
  if (desk.original?.update) actions.push({ label: "Update original", run: desk.original.update });
  if (desk.original?.replace) actions.push({
    label: desk.original.source.isReplacing ? "Continue replacement…" : "Replace original…",
    run: desk.original.replace,
  });
  if (marks.length) actions.push({ label: "Mark as read", run: proof.markRead });

  return actions;
}

function useKeys(desk: Desk) {
  const {
    modal,
    commands,
    session: { doc },
    toggleEdit,
    copyPrimary,
    help,
    move,
  } = desk;
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (modal || document.querySelector("dialog[open]") || event.isComposing || event.altKey) return;
      const key = event.key.toLowerCase();
      const command = event.metaKey || event.ctrlKey;
      const typing =
        event.target instanceof Element && event.target.closest("input,select,textarea,[contenteditable]");
      if (command && key === "k") commands();
      else if (command && doc && key === "e") toggleEdit();
      else if (command && doc && event.shiftKey && key === "c") copyPrimary();
      else if (command || typing) return;
      else if (key === "?") help();
      else if (mirrorKeys(desk, key)) return event.preventDefault();
      else if (key === "n" || key === "p") move(key === "n" ? 1 : -1);
      else return;
      event.preventDefault();
      event.stopPropagation();
    }
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  });
}
function Surface({ desk }: { desk: Desk }) {
  const {
    workspace: { state, path, offline, movedTo },
    session: { doc, draft, proof, marks, loadError },
    cursor,
    step,
    edit,
    copyPlain,
    create,
    kit,
  } = desk;
  function proofNow() {
    if (!state || !movedTo) return proof;
    carry(state.root, [[path, movedTo]]);
    return sessionFor(state.root, movedTo);
  }
  if (path.endsWith("/") && state) return <FolderView root={state.root} path={path} views={desk.views} />;
  const sentence = "Run `galley guide`, then write the document as a Markdown file in " + state?.root +
    ". Follow the Live edits instructions so I can see where you’re working.";
  return (
    <>
      {doc ? (
        <div className={"work" + (cursor ? " editing" : "")} key={path}>
          {cursor && (
            <Suspense fallback={<div className="editor">Opening editor…</div>}>
              <Editor value={draft?.text ?? doc.markdown} onChange={proof.type} cursor={cursor} />
            </Suspense>
          )}
          <Reader proof={proof} proofNow={proofNow} doc={doc} marks={marks} step={step} jump={(line) => edit({ line })}
            live={draft ? undefined : desk.workspace.activity.live} />
          {kit}
        </div>
      ) : !path && state ? (
        <section className="empty">
          <h1>No documents yet</h1>
          <p>Give your agent this instruction or create a document here.</p>
          <blockquote>{sentence}</blockquote>
          <button className="secondary" onClick={() => copyPlain(sentence, "Instruction copied")}>
            <Copy />
            Copy instruction
          </button>
          <button onClick={create}>
            <Plus />
            New document
          </button>
          <button onClick={desk.bring}>
            <CloudDownload />
            Import from Confluence
          </button>
        </section>
      ) : (
        !loadError && !offline && <p className="empty">Opening library…</p>
      )}
    </>
  );
}

function SaveAlerts({ desk }: { desk: Desk }) {
  const {
    workspace: { offline, gone, path, mirror, problem, dismiss },
    toggleLibrary,
    session,
  } = desk;
  const { proof, storageError, loadError, failure, conflict } = session;
  const isGone = gone !== "" && gone === path;
  return (
    <>
      {" "}
      {offline && <div role="alert">Can’t reach your docs. If Galley stopped, start it again. In a new browser, open the private file shown in Galley’s terminal. Reconnecting…</div>}
      {problem && (
        <div role="alert">
          {problem} <button onClick={dismiss}>Dismiss</button>
        </div>
      )}
      {storageError && <div role="alert">{storageError}</div>}
      {session.doc && desk.views.place === "mine" && !desk.original && desk.page.error && (
        <div role="alert">Couldn’t check the Confluence link. {desk.page.error} <button onClick={desk.page.reload}>Retry</button></div>
      )}
      {isGone && (
        <div role="alert">
          This page is not in Confluence any more. Its doc went to{" "}
          <code translate="no">{trashFor(path, mirror)}</code>. <button onClick={toggleLibrary}>Library</button>
        </div>
      )}
      {loadError && !isGone && (
        <div role="alert">
          {loadError} <button onClick={proof.refresh}>Retry</button>
          <button onClick={toggleLibrary}>Library</button>
        </div>
      )}
      {failure && (
        <div role="alert">
          Save failed. {failure} <button onClick={proof.save}>Retry save</button>
        </div>
      )}
      {conflict && (
        <div role="alert">
          The file changed on disk. Keep your edits or replace them with the file?
          <button onClick={() => proof.resolve(true)}>Keep mine</button>
          <button onClick={() => proof.resolve(false)}>Use the file’s</button>
        </div>
      )}
    </>
  );
}

function saveStatus({ failure, conflict, saving, draft }: Session, editing: boolean) {
  if (failure) return "Save failed";
  if (conflict) return "Conflict";
  if (saving) return "Saving…";
  if (draft) return "Unsaved";
  return editing ? "Saved" : "";
}

function Header({ desk }: { desk: Desk }) {
  const { doc, marks, proof } = desk.session;
  const { path } = desk.workspace;
  const { visible, toggleLibrary, step, move, toggleEdit, cursor } = desk;
  const { busy, copy, dirty, show, file, commands } = desk;
  const status = saveStatus(desk.session, !!cursor);
  return (
    <Toolbar
      send={sendFor(desk)}
      copyHere={desk.views.place === "confluence" ? desk.views.copy : undefined}
      page={desk.original ? undefined : desk.page.info?.page}
      replace={desk.replacing.start}
      linkOriginal={desk.linkOriginal}
      copyLink={desk.copyLink}
      path={doc || path.endsWith("/") ? path : ""}
      show={visible ? undefined : toggleLibrary}
      liveCount={desk.workspace.activity.live.length}
      count={marks.length}
      position={step?.index}
      step={move}
      clear={proof.markRead}
      edit={toggleEdit}
      editing={!!cursor}
      status={status}
      history={() => show("history")}
      copy={copy}
      busy={busy}
      dirty={dirty}
      operation={show}
      file={file}
      commands={commands}
    />
  );
}

function SyncDialog({ desk, modal }: { desk: Desk; modal: SyncModal }) {
  const { views, workspace } = desk;
  const close = () => {
    desk.close();
    desk.page.reload();
    void workspace.refresh();
  };
  const connect = (isAnother: boolean, folder?: string) => views.connectThen(() => {
    if (modal === "bulk" && folder !== undefined) views.bulk(folder);
    else desk.show(modal);
  }, isAnother);
  const open = (path: string, target?: { site: string; pageId: string }) => {
    close();
    views.select(path, "go-to");
    location.hash = link(path);
    if (target) desk.reviewPage({ path, ...target });
  };
  if (modal === "import" || modal === "sync-folder") {
    return <ImportDialog close={close} connect={connect} open={open} workspace={workspace}
      target={modal === "sync-folder" ? views.selectedImport : undefined} reload={views.reloadImports} />;
  }
  if (modal === "bulk-originals") {
    return <BulkOriginals key={views.originalsFolder} root={workspace.state?.root ?? ""} folder={views.originalsFolder}
      close={close} open={open} connect={(site) => views.connectThen(() => desk.show(modal), false, site)} />;
  }
  return <PushDialog workspace={workspace} mode={modal} initialFolder={views.bulkFolder} close={close}
    connect={connect} open={open} resolve={(conflict) => { close(); views.askResolve(conflict); }} />;
}

function NewDialog({ desk, state, complete }: { desk: Desk; state: State; complete: (path: string) => void }) {
  const { views, workspace, close } = desk;
  const { path, docs } = workspace;
  const { mirror, view, place } = views;
  const here = place === view ? path : "";
  const inSpace = mirror && view === "confluence";
  return (
    <FileDialog
      mode="new"
      state={state}
      path={path}
      folder={folderOf(here)}
      place={inSpace ? <ParentField mirror={mirror} docs={docs} path={here} /> : undefined}
      close={close}
      complete={complete}
    />
  );
}

function Modals({ desk, library }: { desk: Desk; library: React.ReactNode }) {
  const { workspace, modal, close } = desk;
  const { doc, proof } = desk.session;
  const { docs, path, state, mirror } = workspace;
  const complete = (target: string) => {
    close();
    workspace.complete(target);
  };
  return (
    <>
      {" "}
      <MirrorModals modal={modal} views={desk.views} path={path} hasSource={!!desk.original} close={close} />
      {modal === "drawer" && (
        <Dialog title="Library" kind="drawer" close={close}>
          {library}
        </Dialog>
      )}
      {modal === "help" && <Shortcuts close={close} />}
      {modal === "commands" && (
        <GoTo
          docs={docs}
          root={state?.root}
          path={path}
          mirror={mirror}
          view={desk.views.view}
          arranged={desk.views.arranged}
          actions={paletteActions(desk)}
          close={close}
          open={(target) => {
            desk.views.select(target, "go-to");
            location.hash = link(target);
          }}
        />
      )}
      {isSyncModal(modal) && <SyncDialog desk={desk} modal={modal} />}
      {modal === "replace" && desk.replacing.job && (
        <ReplaceDialog job={desk.replacing.job} connect={desk.replacing.connect} titleOf={desk.replacing.titleOf} close={close} />
      )}
      {modal === "link-original" && doc && desk.views.place === "mine" && (
        <LinkOriginal doc={doc} proof={proof} page={desk.page} close={close} />
      )}
      {modal === "history" && doc && <HistoryDialog path={path} title={doc.title} proof={proof} hash={doc.hash} notify={desk.notify} close={close} />}
      {state && modal === "new" && <NewDialog desk={desk} state={state} complete={complete} />}
      {state && (modal === "rename" || modal === "trash") && (
        <FileDialog mode={modal} state={state} path={path} trash={trashFor(path, mirror)} close={close} complete={complete} />
      )}
    </>
  );
}

function App() {
  const desk = useDesk();
  useKeys(desk);
  const { workspace, visible, close, mobile, toggleLibrary, theme, create, help, toast } = desk;
  const { state, path } = workspace;
  const jump = useReaderJump(path, desk.session, workspace.activity.live, desk.notify);
  const library = (
    <Library
      state={state}
      activity={workspace.activity}
      offline={workspace.offline}
      views={desk.views}
      path={path}
      select={(target, match) => {
        jump(target, match);
        desk.views.select(target);
        close();
      }}
      hide={mobile ? close : toggleLibrary}
      theme={theme.toggle}
      dark={theme.dark}
      create={create}
      bring={desk.bring}
      push={desk.push}
      help={help}
      goTo={desk.commands}
    />
  );
  return (
    <div className="app">
      {visible && <DesktopLibrary>{library}</DesktopLibrary>}
      <main>
        <Header desk={desk} />
        {desk.original && <Original {...desk.original} error={desk.page.error} retry={desk.page.reload} />}
        <SaveAlerts desk={desk} />
        <ReplaceNotices jobs={desk.replacing.jobs} open={desk.replacing.job} show={desk.replacing.reopen} />
        <Surface desk={desk} />
        <div className="toast" role="status">
          {toast}
        </div>
      </main>
      <Modals desk={desk} library={library} />
    </div>
  );
}

rememberKey();
createRoot(document.getElementById("root")!).render(<App />);
