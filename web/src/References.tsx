import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Copy, FileText, Folder, Link2, RefreshCw } from "lucide-react";
import { localId } from "../../src/core/local-link";
import type { State } from "./api";
import { Dialog } from "./Dialogs";
import { link, localLink } from "./model";
import { tree, type TreeItem } from "./tree";
import type { Views } from "./useViews";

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

function SyncFolder({ views, path, close }: { views: Views; path: string; close?: () => void }) {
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
      {folder && <SyncFolder views={views} path={target} close={close} />}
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
export function FolderView({ path, views }: { path: string; views: Views }) {
  const { docs, mirror } = views;
  const inside = docs.filter((doc) => doc.path.startsWith(path));
  const parent = path.slice(0, -1);
  const page = docs.find((doc) => doc.path === parent + ".md");
  const name = mirror?.folders[parent] ?? page?.title ?? parent.split("/").pop();
  const items = tree(inside, { ...mirror, prefix: path });
  const exists = items.length || page || mirror?.folders[parent];
  return (
    <section className="folder-view" aria-label="Folder contents">
      <small translate="no">{path}</small>
      <h1>{name}</h1>
      {exists && <SyncFolder views={views} path={path} />}
      {page && <a href={link(page.path)}><FileText />Open parent page</a>}
      {!items.length && <p>{exists ? "This folder is empty." : "This folder is no longer here. Choose a folder in the library."}</p>}
      {items.map((item) => (
        <a key={item.path} href={link(item.folder || item.path)}>
          {item.folder ? <Folder /> : <FileText />} {item.title}
        </a>
      ))}
    </section>
  );
}
