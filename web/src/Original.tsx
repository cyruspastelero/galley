import { ExternalLink, RefreshCw } from "lucide-react";
import type { OriginalLocation, OriginalPage } from "./confluence";
import "./original.css";

/** Show the original title, even if the Markdown heading or the local path has changed. */
export function SourceLocation({ source, label = "Copied from" }: { source: OriginalLocation; label?: string }) {
  const title = source.title || "Page " + source.pageId;
  const trail = [source.site, ...source.trail].join(" / ");
  return (
    <div className="source-location">
      <div>
        {label}
        <a href={source.url} target="_blank" rel="noreferrer" title={trail + " / " + title}>
          <span>{title}</span>
          <ExternalLink />
        </a>
      </div>
      <span translate="no" title={trail}>{trail}</span>
    </div>
  );
}

interface Props {
  source: OriginalPage;
  folder?: { title: string; sync: () => void; busy: boolean };
  update?: () => void;
  replace?: () => void;
  error: string;
  retry: () => void;
}

export function Original({ source, folder, update, replace, error, retry }: Props) {
  return (
    <section className="original" aria-label="Confluence source">
      <SourceLocation source={source} />
      {error ? (
        <div role="alert">{error} <button onClick={retry}>Retry</button></div>
      ) : (
        <div className="original-actions">
          {folder && <button className="secondary" title={"Sync " + folder.title} disabled={folder.busy} onClick={folder.sync}>
            <RefreshCw />Sync folder
          </button>}
          {!source.isReplacing && <button className="primary" disabled={!update} onClick={update}>Update original</button>}
          <button className="secondary" disabled={!replace} onClick={replace}>
            {source.isReplacing ? "Continue replacement…" : "Replace original…"}
          </button>
        </div>
      )}
    </section>
  );
}
