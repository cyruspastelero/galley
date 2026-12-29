import { useLayoutEffect, useRef } from "react";
import { Folder, Layers } from "lucide-react";
import type { DocSummary } from "../../src/core/types";
import { ChooseParent, type Parent } from "./ChooseParent";
import type { Mirror } from "./mirror";
import "./bulk-scope.css";

/** Include empty Confluence folders and branches with pending moves or deletions. */
export function foldersIn(mirror: Mirror, docs: DocSummary[]): Parent[] {
  const prefix = mirror.folder + "/";
  const folders = new Set(Object.keys(mirror.folders).filter((path) => path.startsWith(prefix)));
  for (const { path } of [...docs, ...mirror.changes]) {
    if (!path.startsWith(prefix)) continue;
    let end = path.lastIndexOf("/");
    while (end >= prefix.length) {
      folders.add(path.slice(0, end));
      end = path.lastIndexOf("/", end - 1);
    }
  }
  const titles = new Map([...mirror.changes, ...docs].map(({ path, title }) => [path, title]));
  return [...folders].map((path): Parent => {
    let parent = mirror.folder;
    const above = path.slice(prefix.length).split("/").map((part) => {
      parent += "/" + part;
      return mirror.folders[parent] ?? titles.get(parent + ".md") ?? titles.get(parent + "/index.md") ?? part;
    });
    const label = above.pop()!;
    return { id: path, label, above, detail: above.join(" / ") || "Top of space", kind: "Folder" };
  }).sort((a, b) => [...a.above, a.label].join("/").localeCompare([...b.above, b.label].join("/")));
}

interface Props {
  name: string;
  folders: Parent[];
  /** Empty string is the full personal space. Undefined means a folder is still being chosen. */
  folder: string | undefined;
  pick: (folder: string | undefined) => void;
  busy: boolean;
  reviewing: boolean;
  finished: boolean;
}

export function BulkScope({ name, folders, folder, pick, busy, reviewing, finished }: Props) {
  const entire = folder === "";
  const selected = folders.find(({ id }) => id === folder);
  const path = selected ? [...selected.above, selected.label].join(" / ") : folder;
  const summary = useRef<HTMLDivElement>(null);
  const choices = useRef<HTMLDivElement>(null);
  const compact = busy || reviewing || finished;
  useLayoutEffect(() => {
    if (compact) summary.current?.focus({ preventScroll: true });
    else if (document.activeElement === document.body) choices.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
  }, [compact, busy, finished]);
  if (compact) {
    const Icon = entire ? Layers : Folder;
    return (
      <div className="bulk-selection" tabIndex={-1} ref={summary}>
        <Icon />
        <div><strong>{entire ? "Entire personal space" : path}</strong><small>{name}</small></div>
        {!busy && !finished && <button className="secondary" onClick={() => pick(folder)}>Change</button>}
      </div>
    );
  }
  return (
    <div className="bulk-scope">
      <p>Personal space <span aria-hidden="true">·</span> <strong>{name}</strong></p>
      <div className="scope-options" role="group" aria-label="What to sync" ref={choices}>
        <button aria-pressed={entire} data-initial-focus={entire || undefined} onClick={() => pick("")}>
          <Layers />Entire space
        </button>
        <button aria-pressed={!entire} disabled={!folders.length} onClick={() => { if (entire) pick(undefined); }}>
          <Folder />One folder
        </button>
      </div>
      {!entire && (
        <>
          <ChooseParent options={folders} selected={selected} select={(value) => pick(value?.id)} busy={busy} foldersOnly />
          {selected && <output>{path}</output>}
          {folder && !selected && <p role="alert">That folder is no longer here. Choose another folder.</p>}
        </>
      )}
      <p>
        {!entire && "Includes the folder’s page and all pages inside it. "}
        Galley downloads changed pages first. You review local changes before sending them.
      </p>
    </div>
  );
}
