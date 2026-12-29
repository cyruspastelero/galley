import { useEffect, useRef, useState } from "react";
import { Check, ChevronRight, Folder, LoaderCircle, TriangleAlert } from "lucide-react";
import { canUpdate, reviewOriginals, updateCopy, type OriginalPlan, type OriginalProgress, type OriginalRow } from "./bulk-originals";
import { Dialog } from "./Dialogs";
import { message } from "./model";
import { PageComparison } from "./PageComparison";
import "./bulk-originals.css";

interface Props {
  root: string;
  folder: string;
  close: () => void;
  open: (path: string) => void;
  connect: (site: string) => void;
}

function useOriginals({ root, folder }: Props) {
  const [attempt, setAttempt] = useState(0);
  const [plan, setPlan] = useState<OriginalPlan>();
  const [error, setError] = useState("");
  const [focus, setFocus] = useState("");
  const [selected, choose] = useState(new Set<string>());
  const [progress, setProgress] = useState<OriginalProgress>();
  const [finished, finish] = useState(false);
  const [stopping, setStopping] = useState(false);
  const stop = useRef(false);
  const active = useRef<AbortController>(undefined);
  const sending = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    void reviewOriginals(root, folder, signal, setProgress).then(
      (result) => {
        if (signal.aborted) return;
        const ready = result.rows.filter(canUpdate);
        setPlan(result);
        choose(new Set(multipleSpaces(ready) ? [] : ready.map((row) => row.path)));
        setFocus(ready[0]?.path ?? result.rows[0]?.path ?? "");
        setProgress(undefined);
      },
      (error) => {
        if (signal.aborted) return;
        controller.abort();
        setError(message(error));
      },
    );
    return () => controller.abort();
  }, [attempt, root, folder]);

  function checkAgain() {
    setPlan(undefined);
    setProgress(undefined);
    finish(false);
    setError("");
    setStopping(false);
    setAttempt(attempt + 1);
  }

  async function update() {
    const signal = active.current?.signal;
    if (!signal || !plan || sending.current || finished || !selected.size) return;
    sending.current = true;
    stop.current = false;
    const queue = plan.rows.filter((row) => canUpdate(row) && selected.has(row.path));
    const rows = [...plan.rows];
    try {
      for (const [index, row] of queue.entries()) {
        if (signal.aborted) return;
        if (stop.current) {
          rows[rows.indexOf(row)] = { ...row, stopped: true };
          continue;
        }
        setProgress({ phase: "updating", completed: index, total: queue.length, title: row.title });
        rows[rows.indexOf(row)] = await updateCopy(root, row, signal);
        if (signal.aborted) return;
        setPlan({ ...plan, rows: [...rows] });
      }
      setPlan({ ...plan, rows });
      setProgress(undefined);
      finish(true);
      setFocus((rows.find((row) => row.issue) ?? rows.find((row) => row.updated))?.path ?? focus);
    } catch (error) {
      if (!signal.aborted) setError(message(error));
    } finally {
      sending.current = false;
    }
  }

  function select(path: string) {
    const next = new Set(selected);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    choose(next);
  }
  const ready = plan?.rows.filter(canUpdate) ?? [];
  return {
    plan, error, focus, setFocus, selected, select, progress, finished, stopping, update, checkAgain, ready,
    writing: progress?.phase === "updating",
    mixed: !!plan && multipleSpaces(plan.rows),
    toggleAll: () => choose(new Set(selected.size === ready.length ? [] : ready.map((row) => row.path))),
    halt: () => { stop.current = true; setStopping(true); },
  };
}

type Review = ReturnType<typeof useOriginals>;

function multipleSpaces(rows: OriginalRow[]) {
  return new Set(rows.filter(canUpdate).map(({ copy }) => copy!.source.site + "/" + copy!.source.spaceId)).size > 1;
}

const stages = {
  checking: "Checking local copies",
  comparing: "Comparing with Confluence",
  updating: "Updating originals",
};

function ReviewProgress({ progress }: { progress?: OriginalProgress }) {
  const label = stages[progress?.phase ?? "checking"];
  const count = progress && progress.completed + " of " + progress.total;
  return (
    <div className="originals-progress" role="status" data-phase={progress?.phase}>
      <span><LoaderCircle aria-hidden="true" />{label}</span>
      <span aria-live="off">{count}</span>
      <progress aria-label={label} aria-valuetext={count} max={progress?.total ?? 1} value={progress?.completed} />
      <small aria-live="off" translate={progress ? "no" : undefined} title={progress?.title}>
        {progress ? <bdi>{progress.title}</bdi> : "Finding documents linked to Confluence…"}
      </small>
    </div>
  );
}

function Summary({ review }: { review: Review }) {
  const { plan, ready, progress, finished } = review;
  if (!plan || progress) return <ReviewProgress progress={progress} />;
  const blocked = plan.rows.filter((row) => row.issue).length;
  const updated = plan.rows.filter((row) => row.updated).length;
  const counts = [
    finished ? updated + " updated" : ready.length ? ready.length + " ready" : "",
    blocked === 1 ? "1 needs review" : blocked ? blocked + " need review" : "",
    plan.unchanged + " unchanged",
    finished && plan.rows.length > blocked + updated ? (plan.rows.length - blocked - updated) + " not sent" : "",
  ];
  return <span role="status">{counts.filter(Boolean).join(" · ")}</span>;
}

function label(row: OriginalRow, finished: boolean) {
  if (row.updated) return <span className="originals-done"><Check />Updated</span>;
  if (row.issue) return <span className="originals-issue"><TriangleAlert />Needs review</span>;
  if (row.stopped || finished) return <small>Not sent</small>;
  return null;
}

function Copies({ review, folder }: { review: Review; folder: string }) {
  const { plan, ready, focus, setFocus, selected, select, writing, finished, toggleAll } = review;
  return (
    <section className="originals-list" aria-label="Copies in this folder">
      {!finished && ready.length > 1 && (
        <button className="originals-toggle" onClick={toggleAll} disabled={writing}>
          {selected.size === ready.length ? "Deselect all" : "Select all"}
        </button>
      )}
      <ul>
        {plan!.rows.map((row) => (
          <li key={row.path} data-current={focus === row.path || undefined}>
            {!finished && canUpdate(row) && <input type="checkbox" aria-label={"Include " + row.path}
              disabled={writing} checked={selected.has(row.path)} onChange={() => select(row.path)} />}
            <button aria-label={"Review " + row.path} aria-pressed={focus === row.path} title={row.path} onClick={() => setFocus(row.path)}>
              <span>{row.title}</span>
              <small translate="no">{row.path.slice(folder.length)}</small>
              {review.mixed && row.copy && (
                <small title={row.copy.source.trail.join(" / ")}>
                  {row.copy.source.site.split(".")[0]} / {row.copy.source.trail[0] || "Space " + row.copy.source.spaceId}
                </small>
              )}
              {label(row, finished)}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Detail({ row, props, review }: { row: OriginalRow; props: Props; review: Review }) {
  const { copy, issue, reconnect, comparison, updated, person } = row;
  const site = copy?.source.site;
  const where = copy && [site, ...copy.source.trail, copy.source.title].join(" / ");
  return (
    <section className="originals-detail" aria-label="Original page">
      <h3>{row.title}</h3>
      {where && <div className="originals-source" title={where}>
        {person && <span>{updated ? "Updated by" : "Account"} <strong>{person}</strong></span>}
        <span translate="no">{where}</span>
      </div>}
      {issue && (
        <div className="originals-problem">
          <span>{issue}</span>
          {reconnect ?
            <button className="secondary" disabled={review.writing} onClick={() => props.connect(reconnect)}>Connect</button> :
            <button className="secondary" disabled={review.writing} onClick={() => props.open(row.path)}>Open document</button>}
        </div>
      )}
      {updated && (
        <div className="originals-result">
          <a href={updated.url} target="_blank" rel="noreferrer">View updated page</a>
          {updated.notes.map(({ message }, index) => <p key={index}>{message}</p>)}
        </div>
      )}
      {comparison && <PageComparison comparison={comparison} />}
    </section>
  );
}

function Actions({ review, close }: { review: Review; close: () => void }) {
  const { error, plan, ready, selected, finished, writing, stopping, update, checkAgain, halt } = review;
  if (writing) return <div className="actions">
    <button disabled={stopping} onClick={halt}>{stopping ? "Stopping…" : "Stop after this page"}</button>
  </div>;
  const send = !finished && ready.length > 0;
  return <div className="actions">
    {(error || plan) && <button className="originals-retry" onClick={checkAgain}>Check again</button>}
    <button onClick={close} className={!send && plan ? "primary" : ""}>{finished || (plan && !send) ? "Done" : "Cancel"}</button>
    {send && <button className="primary" disabled={!selected.size} onClick={update} onKeyDown={(event) => event.repeat && event.preventDefault()}>
      {!selected.size ? "Select pages" : selected.size === 1 ? "Update 1 original" : "Update " + selected.size + " originals"}
    </button>}
  </div>;
}

export function BulkOriginals(props: Props) {
  const review = useOriginals(props);
  const { plan, focus, error, writing } = review;
  const row = plan?.rows.find((item) => item.path === focus);
  return (
    <Dialog title="Bulk update originals" kind="bulk-originals" locked={writing} close={props.close}>
      <div className="originals-summary">
        <span><Folder />My docs <ChevronRight /><span translate="no" title={props.folder}>{props.folder}</span></span>
        {!error && <Summary review={review} />}
      </div>
      {review.mixed && !review.finished && !writing && <p className="originals-mixed">
        These pages belong to multiple spaces. Check each destination and select the originals to update.
      </p>}
      {error ? <p role="alert">{error}</p> : row ? (
        <div className="originals-review">
          <Copies review={review} folder={props.folder} />
          <Detail key={row.path} row={row} props={props} review={review} />
        </div>
      ) : plan && (
        <div className="originals-empty">
          <h3>No changes to send</h3>
          <p>{plan.unchanged ? "No local edits to linked copies in this folder or its subfolders." :
            "No linked copies here. Import a Confluence page or use Link original on a document first."}</p>
        </div>
      )}
      <Actions review={review} close={props.close} />
    </Dialog>
  );
}
