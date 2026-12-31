import { type ReactNode, useEffect, useState } from "react";
import { CloudDownload, ExternalLink, FolderSync, Plus, RefreshCw } from "lucide-react";
import { ago, viewNames, type Mirror, type View } from "./mirror";
import { link } from "./model";
import { SiteField, useSites } from "./Sites";
import { Progress } from "./SyncProgress";
import type { Views } from "./useViews";

const order: View[] = ["confluence", "mine"];

export function ViewTabs({ view, show }: { view: View; show: (view: View) => void }) {
  function move(event: React.KeyboardEvent<HTMLDivElement>) {
    const next =
      event.key === "Home" ? order[0] : event.key === "End" ? order.at(-1) : /^Arrow(Left|Right)$/.test(event.key) && order.find((item) => item !== view);
    if (!next) return;
    event.preventDefault();
    show(next);
    event.currentTarget.querySelector<HTMLElement>("#view-" + next)?.focus();
  }
  return (
    <div className="views" role="tablist" aria-label="Library view" onKeyDown={move}>
      {order.map((item) => (
        <button
          key={item}
          id={"view-" + item}
          role="tab"
          aria-selected={item === view}
          aria-controls="library-view"
          tabIndex={item === view ? 0 : -1}
          onClick={() => show(item)}
        >
          {viewNames[item]}
        </button>
      ))}
    </div>
  );
}

function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function Status({ mirror, running }: { mirror: Mirror; running: boolean }) {
  const now = useNow();
  let text = "Not synced yet";
  if (running) text = "Syncing…";
  else if (!mirror.isSynced) text = "Not synced: nothing comes in or goes out";
  else if (mirror.lastSyncedAt) text = "Synced";
  return (
    <span className="sync-status" role="status">
      {text}
      {/* The minutes tick by, and a screen reader should not read each one out. */}
      {text === "Synced" && <span aria-live="off"> {ago(mirror.lastSyncedAt!, now)}</span>}
    </span>
  );
}

function Failure({ views, mirror }: { views: Views; mirror?: Mirror }) {
  const { failure, running } = views;
  // While syncing is off there is no error to show, unless the copy itself is not in order.
  const isBroken = mirror?.errorCode === "damaged" || mirror?.errorCode === "missing";
  const text = failure?.text ?? (mirror?.isSynced || isBroken ? mirror?.error : null);
  const code = failure?.code ?? mirror?.errorCode;
  if (!text || running) return null;
  return (
    <div role="alert">
      {text}
      {code === "not-connected" || code === "wrong-site" ? (
        <button onClick={() => views.connectThen(mirror ? views.sync : () => undefined, code === "wrong-site")}>Connect</button>
      ) : code === "missing" ? (
        mirror?.isSynced && <button onClick={() => views.start()}>Copy it again</button>
      ) : (
        mirror?.isSynced && <button onClick={views.sync}>Try again</button>
      )}
    </div>
  );
}

function Conflicts({ views, mirror, review }: { views: Views; mirror: Mirror; review: () => void }) {
  if (!mirror.conflicts.length) return null;
  return (
    <section className="conflicts" aria-label="Conflicts">
      <h3>{mirror.conflicts.length === 1 ? "1 conflict" : mirror.conflicts.length + " conflicts"}</h3>
      {mirror.isSynced && mirror.conflicts.some(({ isMoved, isGone }) => !isMoved && !isGone) && <small>To keep yours, open the doc and choose Update page.</small>}
      <ul>
        {mirror.conflicts.map((conflict) => (
          <li key={conflict.path}>
            <a href={link(conflict.path)} onClick={() => views.select(conflict.path)}>
              {conflict.title}
            </a>
            <small>{conflict.reason}</small>
            {mirror.isSynced && (
              <button
                className="secondary"
                aria-label={(conflict.isGone ? "Choose what happens to " : "Use Confluence’s version of ") + conflict.title}
                onClick={() => views.askResolve(conflict)}
              >
                {conflict.isGone ? "Put back or delete…" : "Use Confluence’s version"}
              </button>
            )}
            {mirror.isSynced && conflict.isMoved && (
              <button
                className="secondary"
                aria-label={"Keep " + conflict.title + " where it is here"}
                disabled={views.running}
                onClick={review}
              >
                Keep my place for it
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function SpaceHeader({ views, review, create, children }: { views: Views; review: () => void; create: () => void; children?: ReactNode }) {
  const mirror = views.mirror!;
  const count = mirror.changes.length;
  return (
    <div className="space" data-off={!mirror.isSynced || undefined}>
      <div className="row folder-title">
        {mirror.spaceUrl ? (
          <a href={mirror.spaceUrl} target="_blank" rel="noreferrer" title={"Open the space on " + mirror.site}>
            <strong translate="no">{mirror.spaceName}</strong>
            <ExternalLink />
          </a>
        ) : (
          <strong>{mirror.spaceName}</strong>
        )}
        {children}
        <button aria-label="New document" title="New document" onClick={create}>
          <Plus />
        </button>
      </div>
      <div className="row sync">
        <button
          className="switch"
          role="switch"
          aria-checked={mirror.isSynced}
          aria-label="Synced"
          title={mirror.isSynced ? "Turn syncing off" : "Turn syncing on"}
          aria-disabled={!views.canToggle}
          disabled={!views.canToggle}
          onClick={views.toggle}
        />
        <Status mirror={mirror} running={views.running} />
        {mirror.isSynced && (
          <button aria-label="Sync now" title="Sync now" aria-disabled={views.running} disabled={views.running} onClick={views.sync}>
            <RefreshCw />
          </button>
        )}
      </div>
      {views.progress && <Progress value={views.progress} />}
      {mirror.isSynced && (
        <button className="secondary bulk-sync" disabled={views.running} onClick={() => views.bulk()}>
          <FolderSync />
          Bulk sync
        </button>
      )}
      <Failure views={views} mirror={mirror} />
      {count > 0 && (
        <div className="row pending">
          <span>{count === 1 ? "1 change" : count + " changes"} made here</span>
          {mirror.isSynced && (
            <button className="secondary" disabled={views.running} onClick={review}>
              Review
            </button>
          )}
        </div>
      )}
      <Conflicts views={views} mirror={mirror} review={review} />
    </div>
  );
}

/** Asks nothing of Confluence until the button is pressed. */
export function SpaceSetup({ views }: { views: Views }) {
  const sites = useSites();
  return (
    <div className="space setup">
      <h3>Your personal space, copied here</h3>
      <p>The same pages in the same order. New edits in Confluence come in by themselves. Yours go up only after you approve them.</p>
      <p>Docs here that are already pages in that space move to this view. All others stay in My docs, on this computer.</p>
      <Failure views={views} />
      {sites.several && <SiteField sites={sites.sites} site={sites.site} pick={sites.pick} disabled={views.busy} />}
      <button className="primary" disabled={views.busy || views.running || sites.isOpen} onClick={() => views.start(sites.site)}>
        <CloudDownload />
        Copy my personal space
      </button>
      {views.progress ? <Progress value={views.progress} /> : <p role="status">{views.starting && "Copying your pages…"}</p>}
    </div>
  );
}
