import { useState } from "react";
import { ExternalLink, Folder } from "lucide-react";
import { RequestError } from "./api";
import { confluence, type ImportedFolder, type ImportedPage, type ImportResult, type PageTarget } from "./confluence";
import { Dialog } from "./Dialogs";
import { link, message } from "./model";
import { saveEverything } from "./proof";
import { SiteField, useSites } from "./Sites";
import { Progress } from "./SyncProgress";
import type { useWorkspace } from "./workspace";
import "./import-dialog.css";

interface Props {
  workspace: ReturnType<typeof useWorkspace>;
  target?: ImportedFolder;
  reload: () => void;
  close: () => void;
  connect: (isAnother: boolean) => void;
  open: (path: string, target?: PageTarget) => void;
}

const labels = { created: "Copied here", updated: "Updated here", unchanged: "Already up to date", skipped: "Skipped" };

function Source({ folder }: { folder: ImportedFolder }) {
  return (
    <div className="import-source">
      <Folder />
      <div>
        <a href={folder.url} target="_blank" rel="noreferrer">{folder.title} <ExternalLink /></a>
        <small translate="no">{folder.site} → My docs / {folder.path}</small>
      </div>
    </div>
  );
}

function Results({ result, open, close }: Pick<Props, "open" | "close"> & { result: ImportResult }) {
  const { pages, folder } = result;
  const first = pages[0];
  const review = pages.filter((item) => item.reviewPageId);
  const other = pages.filter((item) => !item.reviewPageId);
  const unchanged = other.filter((item) => item.result === "unchanged");
  const changes = other.filter((item) => item.result !== "unchanged");
  function row(item: ImportedPage) {
    const { path, title, reviewPageId, reason, lost } = item;
    return (
      <li key={path}>
        {item.result === "skipped" && !reviewPageId ? <span>{title}</span> : (
          <a href={link(path)} aria-label={"Open " + title + " in My docs"} title={path} onClick={() => open(path)}>{title}</a>
        )}
        {folder && <small translate="no">{path}</small>}
        <small>
          {reviewPageId ? "Edited in My docs" : labels[item.result]}
          {reason && ": " + reason}
          {lost.length > 0 && ". Kept in Confluence, not editable here: " + lost.join(", ")}
        </small>
        {folder && reviewPageId && <button className="secondary" aria-label={"Review changes for " + title}
          onClick={() => open(path, { site: folder.site, pageId: reviewPageId })}>Review changes</button>}
      </li>
    );
  }
  return (
    <>
      <div className="location-content steps">
        {folder ? (
          <>
            <Source folder={folder} />
            {!!review.length && <>
              <h3>Local edits</h3>
              <p>Compare each edit before updating its original. Nothing has been sent to Confluence.</p>
              <ul>{review.map(row)}</ul>
            </>}
            {!!changes.length && <><h3>In My docs</h3><ul>{changes.map(row)}</ul></>}
            {!changes.length && !review.length && <p role="status">This folder is up to date.</p>}
            {!!unchanged.length && <details><summary>{unchanged.length} unchanged</summary><ul>{unchanged.map(row)}</ul></details>}
          </>
        ) : <ul>{pages.map(row)}</ul>}
      </div>
      <div className="actions">
        <button onClick={close}>Done</button>
        {folder ? <button className="primary" onClick={() => open(folder.path + "/")}>Open folder</button> :
          first && first.result !== "skipped" && <button className="primary" onClick={() => open(first.path)}>Open in My docs</button>}
      </div>
    </>
  );
}

export function ImportDialog({ workspace, target, close, connect, open, reload }: Props) {
  const { mirror, progress, state } = workspace;
  const [source, setSource] = useState<"mine" | "link">(mirror ? "link" : "mine");
  const sites = useSites();
  const [result, setResult] = useState<ImportResult>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; code?: string }>();
  const otherSync = !busy && (!!progress || mirror?.isRunning);
  async function submit(form: FormData) {
    if (busy || otherSync) return;
    setBusy(true);
    setError(undefined);
    try {
      const prefix = target ? target.path + "/" : undefined;
      await saveEverything(state?.root ?? "", (path) => prefix ? path.startsWith(prefix) : !mirror || !path.startsWith(mirror.folder + "/"));
      const incoming = target ? await confluence.syncFolder(target)
        : source === "mine" ? await confluence.import(null, sites.site) : await confluence.import(String(form.get("page")).trim());
      setResult(incoming);
      if (incoming.folder) reload();
      await workspace.refresh();
    } catch (reason) {
      setError({ text: message(reason), code: reason instanceof RequestError ? reason.code : undefined });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={target ? "Sync folder" : "Import from Confluence"} kind="bulk-dialog import-dialog" locked={busy} close={close}>
      {result ? <Results result={result} open={open} close={close} /> : (
        <form onSubmit={(event) => {
          event.preventDefault();
          void submit(new FormData(event.currentTarget));
        }}>
          <div className="location-content">
            {target ? <>
              <Source folder={target} />
              <p>Bring in new and changed pages from this folder and its subfolders. Your edits stay in My docs until you review and send them.</p>
            </> : <>
              <p>Copy a page, folder or space into My docs. You can review each copy before updating the original in Confluence.</p>
              {!mirror && (
                <label>
                  Import from
                  <select disabled={busy} value={source} onChange={(event) => setSource(event.target.value === "mine" ? "mine" : "link")}>
                    <option value="mine">My personal space</option>
                    <option value="link">Page, folder or space URL</option>
                  </select>
                </label>
              )}
              {source === "mine" && sites.several && <SiteField sites={sites.sites} site={sites.site} pick={sites.pick} disabled={busy} />}
              {source === "link" && (
                <label>
                  Page, folder or space URL
                  <input name="page" type="url" disabled={busy} required placeholder="https://team.atlassian.net/wiki/spaces/…" />
                  <small>Paste the full browser address. Folders include all readable pages and subfolders.</small>
                </label>
              )}
            </>}
            {otherSync && <p role="status">Another sync is running. You can continue when it finishes.</p>}
            {busy && (progress ? <Progress value={progress} /> : <p role="status">Checking Confluence…</p>)}
            {error && <p role="alert">{error.text}</p>}
          </div>
          <div className="actions">
            {(error?.code === "not-connected" || error?.code === "wrong-site") && (
              <button type="button" onClick={() => connect(error?.code === "wrong-site")}>Connect</button>
            )}
            <button type="button" disabled={busy} onClick={close}>Cancel</button>
            <button className="primary" disabled={busy || otherSync || (!target && source === "mine" && sites.isOpen)}>
              {target ? "Check for changes" : "Import"}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
