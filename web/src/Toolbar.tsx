import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ExternalLink,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CloudOff,
  Copy,
  Ellipsis,
  FilePenLine,
  FilePlus2,
  Files,
  History,
  FileText,
  Link2,
  PanelLeft,
  Pencil,
  Trash2,
  BookOpen,
} from "lucide-react";
import type { CopyTarget } from "../../src/core/types";
import type { Operation } from "./Dialogs";
import { folderOf } from "./model";

function Menu({
  label,
  icon,
  children,
  disabled,
}: {
  label: string;
  icon: ReactNode;
  children: ReactNode;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  return (
    <div
      className="menu"
      ref={root}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        disabled={disabled}
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={() => setOpen(!open)}
      >
        {icon}
      </button>
      {open && (
        <div
          className="popup"
          onClick={() => {
            setOpen(false);
            trigger.current?.focus();
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}

/** Without `run` it only says why the doc can't go. */
export interface Send {
  label: string;
  /** For narrow windows. */
  short?: string;
  run?: () => void;
  isQuiet?: boolean;
}

interface Props {
  page?: { url: string; isCurrent: boolean } | null;
  /** The one way this doc can go to Confluence. */
  send?: Send;
  /** Only for a doc in the Confluence view. */
  copyHere?: () => void;
  /** Only for a doc that has a page. */
  replace?: () => void;
  /** Recover a page for an older copy in My docs. */
  linkOriginal?: () => void;
  copyLink?: () => void;
  path: string;
  show?: () => void;
  liveCount: number;
  count: number;
  position?: number;
  step: (delta: number) => void;
  clear: () => void;
  edit: () => void;
  editing: boolean;
  status: string;
  history: () => void;
  copy: (target: CopyTarget) => void;
  busy: boolean;
  dirty: boolean;
  operation: (mode: Operation) => void;
  file: () => void;
  commands: () => void;
}

export function Toolbar(p: Props) {
  const path = p.path.replace(/\/$/, "");
  const folder = folderOf(path);
  return (
    <header>
      {p.show && (
        <button aria-label="Show library" onClick={p.show} className={p.liveCount ? "has-live-edits" : undefined}
          aria-description={p.liveCount ? p.liveCount + (p.liveCount === 1 ? " live edit" : " live edits") : undefined}>
          <PanelLeft />
        </button>
      )}
      <button className="crumb" translate="no" title={p.path || "Go to"} onClick={p.commands}
        aria-label={"Go to a folder or file" + (p.path ? ", current path " + p.path : "")}
        aria-keyshortcuts="Meta+k Control+k" aria-haspopup="dialog">
        {folder && (
          <>
            <span>{folder}</span>
            <ChevronRight size={14} />
          </>
        )}
        <b>{path.split("/").pop() || "Go to"}</b>
      </button>
      <div className="spacer" />
      {p.page && (
        <a
          className="page-link"
          href={p.page.url}
          target="_blank"
          rel="noreferrer"
          title={p.page.isCurrent && !p.dirty ? "Published. Open page" : "Open page"}
        >
          <span>{p.page.isCurrent && !p.dirty ? "Published" : "Open page"}</span>
          <ExternalLink />
        </a>
      )}
      <span className="save" role="status">
        {p.busy ? "Copying…" : p.status}
      </span>
      {p.path && !p.path.endsWith("/") && (
        <>
          {p.count > 0 && <ChangeControls {...p} />}
          <button className="edit" aria-label={p.editing ? "Read" : "Edit"} onClick={p.edit}>
            {p.editing ? <BookOpen /> : <Pencil />}
            <span>{p.editing ? "Read" : "Edit"}</span>
          </button>
          <CopyButton {...p} />
          {p.copyHere && (
            <button
              className="secondary copy-here"
              title="Copy to My docs to edit privately and review changes before sending them back"
              aria-label="Copy to My docs"
              disabled={p.dirty || p.busy}
              onClick={p.copyHere}
            >
              <Files />
              <span>Copy to My docs</span>
            </button>
          )}
          {p.linkOriginal && (
            <button className="link-original" title="Link original…" aria-label="Link original…" onClick={p.linkOriginal}>
              <Link2 />
              <span>Link original…</span>
            </button>
          )}
          {p.send?.run && (
            <button
              className={(p.send.isQuiet ? "secondary" : "primary") + " send"}
              aria-label={p.send.short && p.send.label}
              onClick={p.send.run}
            >
              {p.send.short ? (
                <>
                  <span className="long">{p.send.label}</span>
                  <span className="short">{p.send.short}</span>
                </>
              ) : (
                p.send.label
              )}
            </button>
          )}
          {p.replace && p.send?.run && (
            <button className="secondary replace-page" title="Replace with a new page under your account" onClick={p.replace} disabled={p.dirty}>
              Replace
            </button>
          )}
          {p.send && !p.send.run && (
            <span className="not-synced" title="Turn syncing on to update this page.">
              <CloudOff />
              {p.send.label}
            </span>
          )}
          <Menu label="Document menu" icon={<Ellipsis />}>
            <button disabled={p.dirty} onClick={() => p.operation("rename")}>
              <FilePenLine />
              Rename or move
            </button>
            {p.copyHere && (
              <button disabled={p.dirty} onClick={p.copyHere}>
                <Files />
                Copy to My docs
              </button>
            )}
            {p.linkOriginal && (
              <button onClick={p.linkOriginal}>
                <Link2 />
                Link original…
              </button>
            )}
            <button onClick={p.file}>
              <Link2 />
              Copy file path
            </button>
            {p.copyLink && (
              <button onClick={p.copyLink}>
                <Link2 />
                Copy local link
              </button>
            )}
            <button onClick={p.history}>
              <History />
              History
            </button>
            {p.replace && (
              <button disabled={p.dirty} onClick={p.replace}>
                <FilePlus2 />
                Replace with a fresh page…
              </button>
            )}
            <button disabled={p.dirty} onClick={() => p.operation("trash")}>
              <Trash2 />
              Move to trash
            </button>
          </Menu>
        </>
      )}
    </header>
  );
}

function CopyButton(p: Props) {
  return (
    <div className="split">
      <button
        onClick={() => p.copy("confluence")}
        disabled={p.dirty || p.busy}
        aria-busy={p.busy}
        aria-label="Copy for Confluence"
        title="Copy formatted text to the clipboard for Confluence"
      >
        <Copy />
        {!p.copyHere && <span>Copy</span>}
      </button>
      <Menu label="Copy options" icon={<ChevronDown />} disabled={p.dirty || p.busy}>
        <button onClick={() => p.copy("google")}>
          <FileText />
          Google Docs or Word
        </button>
        <button onClick={() => p.copy("markdown")}>
          <Copy />
          Markdown
        </button>
      </Menu>
    </div>
  );
}

function ChangeControls(p: Props) {
  return (
    <div className="changes">
      <button
        onClick={() => p.step(1)}
        aria-label={p.count + (p.count === 1 ? " change" : " changes") + ", next change"}
      >
        <span className="count">
          {p.position === undefined ? p.count : p.position + 1 + " / " + p.count}
        </span>
        {p.position === undefined && (p.count === 1 ? " change" : " changes")}
        <ChevronDown />
      </button>
      <button onClick={() => p.step(-1)} aria-label="Previous change">
        <ChevronUp />
      </button>
      <button onClick={p.clear} aria-label="Mark as read" title="Mark as read">
        <CheckCheck />
        <span>Mark as read</span>
      </button>
    </div>
  );
}
