import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUp, CloudUpload, Copy, FileText, Folder, Link2, RefreshCw } from "lucide-react";
import { localId } from "../../src/core/local-link";
import type { State } from "./api";
import { Dialog } from "./Dialogs";
import { ExportFolder } from "./ExportFolder";
import { folderOf, link, localLink } from "./model";
import { tree, type TreeItem } from "./tree";
import type { Views } from "./useViews";
import "./references.css";

interface Props {
  state: State;
  item: TreeItem;
  views: Views;
  close: () => void;
}

function fullPath(root: string, path: string) {
  const separator = /^[a-z]:\\/i.test(root) ? "\\" : "/";
  const base = root.endsWith(separator) ? root : root + separator;
  return base + path.replace(/\/$/, "").split("/").join(separator);
}

function FolderActions({ views, path, close }: { views: Views; path: string; close?: () => void }) {
  if (views.isLocalFolder(path)) {
    const source = views.imports.find((item) => path === item.path + "/");
    return (
      <div className="folder-actions">
        <button className={close ? "secondary" : "primary"} onClick={() => { close?.(); views.bulkOriginals(path); }} disabled={views.running}>
          <CloudUpload />Bulk update originals
        </button>
        {source && (
          <button className="secondary" onClick={() => { close?.(); views.syncFolder(source); }} disabled={views.running}>
            <RefreshCw />Sync folder
          </button>
        )}
      </div>
    );
  }
  if (!views.mirror?.isSynced || !path.startsWith(views.mirror.folder + "/") || !path.endsWith("/")) return null;
  const space = path === views.mirror.folder + "/";
  return (
    <button onClick={() => { close?.(); views.bulk(space ? "" : path.slice(0, -1)); }} disabled={views.running}>
      <RefreshCw />{space ? "Bulk sync personal space" : "Bulk sync this folder"}
    </button>
  );
}

/** A parent page and the folder beside it are different targets, even though they share a row. */
export function ReferenceDialog({ state, item, views, close }: Props) {
  const [folder, chooseFolder] = useState(!!item.folder);
  const [notice, setNotice] = useState("");
  const [manual, setManual] = useState("");
  const copyAttempt = useRef(0);
  const { mirror } = views;
  const target = folder ? item.folder : item.path;
  const path = fullPath(state.root, target);
  const url = state.workspace && localLink(state.workspace, target);
  const folderId = folder ? mirror?.folderIds?.[target.slice(0, -1)] : undefined;
  const pageId = item.page && mirror?.pageIds[item.page.path];
  const kind = folder ? "folder" : "document";
  const id = localId(path, folder);
  const ids = folderId ? { folderId } : pageId ? { pageId } : {};
  const details = new Intl.ListFormat("en").format([
    "path", "local ID", ...(url ? ["Galley link"] : []), ...(folderId || pageId ? ["Confluence ID"] : []),
  ]);
  const agent = JSON.stringify({ kind, path, localId: id, url, ...(folderId || pageId ? { site: mirror?.site, ...ids } : {}) }, null, 2);

  // A clipboard permission prompt can outlive the selected target or a more recent copy.
  function resetCopy() {
    copyAttempt.current += 1;
    setNotice("");
    setManual("");
    return copyAttempt.current;
  }
  async function copy(text: string, success: string) {
    const attempt = resetCopy();
    try {
      await navigator.clipboard.writeText(text);
      if (attempt === copyAttempt.current) setNotice(success);
    } catch {
      if (attempt !== copyAttempt.current) return;
      setManual(text);
      setNotice("Clipboard access is blocked. Copy the text above.");
    }
  }
  const pick = (value: boolean) => {
    resetCopy();
    chooseFolder(value);
  };
  return createPortal(
    <Dialog title="Copy link or path" kind="reference" close={close}>
      <strong>{item.title}</strong>
      {item.folder && item.page && (
        <div className="row" role="group" aria-label="Copy the folder or its document">
          <button aria-pressed={folder} onClick={() => pick(true)}><Folder />Folder</button>
          <button aria-pressed={!folder} onClick={() => pick(false)}><FileText />Document</button>
        </div>
      )}
      <code translate="no">{path}</code>
      <div className="reference-options">
        <button onClick={() => copy(path, "Path copied")}><Copy />{folder ? "Copy folder path" : "Copy file path"}</button>
        {url && <button onClick={() => copy(url, "Local link copied")}><Link2 />Copy local link</button>}
        <button onClick={() => copy(id, "Local ID copied")}><Copy />Copy local ID</button>
        {(folderId || pageId) && (
          <button onClick={() => copy((folderId ?? pageId)!, "ID copied")}>
            <Copy />{folderId ? "Folder" : folder ? "Parent page" : "Page"} ID {folderId ?? pageId}
          </button>
        )}
      </div>
      {folder && <FolderActions views={views} path={target} close={close} />}
      {folder && views.docs.some((doc) => doc.path.startsWith(target)) && <ExportFolder key={target} root={state.root} path={target} />}
      <p>Copy for agent includes this {kind}’s {details}.</p>
      {manual && <textarea key={manual} readOnly autoFocus aria-label="Text to copy" value={manual} onFocus={(event) => event.target.select()} />}
      <div className="actions">
        <span role="status">{notice}</span>
        <button className="primary" onClick={() => copy(agent, "Reference copied")}>Copy for agent</button>
      </div>
    </Dialog>,
    document.body,
  );
}

/** A folder link opens its contents directly, including when it has no parent document. */
export function FolderView({ path, views, root }: { path: string; views: Views; root: string }) {
  const { docs, mirror } = views;
  function describe(folder: string) {
    // The personal space is a separate tree. A local doc beside it cannot be its parent page.
    if (folder === mirror?.folder) return { title: `Confluence · ${mirror.spaceName}`, page: undefined };
    const page = docs.find((doc) => doc.path === folder + ".md") ?? docs.find((doc) => doc.path === folder + "/index.md");
    return { title: page?.title ?? mirror?.folders[folder] ?? views.imports.find((item) => item.path === folder)?.title, page };
  }
  const folder = path.slice(0, -1);
  const missing = mirror?.errorCode === "missing" && path.startsWith(mirror.folder + "/");
  const above = missing ? "" : folderOf(folder);
  const { page, title } = describe(folder);
  const inside = docs.filter((doc) => doc.path.startsWith(path) && doc !== page);
  const items = missing ? [] : tree(inside, { ...mirror, prefix: path });
  const exists = !missing && (items.length > 0 || title !== undefined);
  return (
    <section className="folder-view" aria-label="Folder contents">
      {above && (
        <a className="folder-up" href={link(above + "/")} title={above + "/"}>
          <ArrowUp />Up to {describe(above).title ?? above.split("/").pop()}
        </a>
      )}
      <small translate="no">{path}</small>
      <h1>{title ?? folder.split("/").pop()}</h1>
      {exists && <FolderActions views={views} path={path} />}
      {inside.length > 0 && exists && <ExportFolder key={path} root={root} path={path} />}
      {exists && page && <a href={link(page.path)}><FileText />Open parent page</a>}
      {!items.length && <p>{exists ? "This folder is empty." : "This folder is no longer here. Choose a folder in the library."}</p>}
      {items.map((item) => (
        <a key={item.path} href={link(item.folder || item.path)}>
          {item.folder ? <Folder /> : <FileText />} {item.title}
        </a>
      ))}
    </section>
  );
}
