import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Dialog } from "./Dialogs";
import { message } from "./model";
import type { Proof } from "./proof";
import { Content } from "./Reader";
import { compare, historyApi, type Row, type Shown } from "./versions";

type Version = Awaited<ReturnType<typeof historyApi.list>>["versions"][number];

const day = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function dayOf(time: string) {
  const date = new Date(time);
  return date.toDateString() === new Date().toDateString() ? "Today" : day.format(date);
}

const STEPS: Record<string, (index: number, count: number) => number> = {
  ArrowDown: (index, count) => Math.min(index + 1, count - 1),
  ArrowUp: (index) => Math.max(index - 1, 0),
  Home: () => 0,
  End: (_, count) => count - 1,
};

function Versions({ versions, chosen, choose }: { versions: Version[]; chosen: string; choose: (id: string) => void }) {
  const list = useRef<HTMLDivElement>(null);
  const isReady = versions.length > 0;
  useEffect(() => list.current?.querySelector<HTMLElement>("[aria-selected=true]")?.focus(), [isReady]);
  function step(event: KeyboardEvent) {
    const go = STEPS[event.key];
    if (!go) return;
    event.preventDefault();
    const index = go(versions.findIndex(({ id }) => id === chosen), versions.length);
    choose(versions[index]!.id);
    list.current?.querySelectorAll<HTMLElement>("[role=option]")[index]?.focus();
  }
  return (
    <div className="versions" role="listbox" aria-label="Versions" ref={list} onKeyDown={step}>
      {versions.map(({ id, time, what }, index) => (
        <button key={id} type="button" role="option" aria-selected={id === chosen} tabIndex={id === chosen ? 0 : -1} onClick={() => choose(id)}>
          <span>
            {dayOf(time)}, <time dateTime={time}>{clock.format(new Date(time))}</time>
            {index === 0 && <em>Now</em>}
          </span>
          <small>{what}</small>
        </button>
      ))}
    </div>
  );
}

function countOf(rows: Row[], isFirst: boolean) {
  if (isFirst) return "The oldest version Galley has.";
  const [added, removed] = (["new", "removed"] as const).map((kind) => rows.filter((row) => row.kind === kind).length) as [number, number];
  const parts = [added && `${added} changed or new`, removed && `${removed} taken out`].filter(Boolean);
  return parts.length ? parts.join(", ") + "." : "The text is the same as in the version before.";
}

function Changes({ path, shown: { doc, before } }: { path: string; shown: Shown }) {
  const rows = useMemo(() => compare(before, doc.blocks), [doc, before]);
  const page = useRef<HTMLDivElement>(null);
  const marked = () => [...(page.current?.querySelectorAll<HTMLElement>(".block:is(.removed, :has(.marked))") ?? [])];
  const [at, setAt] = useState(0);
  const count = rows.filter(({ kind }) => kind !== "same").length;
  function go(index: number) {
    setAt(index);
    marked()[index]?.scrollIntoView({ block: "center" });
  }
  useEffect(() => go(0), [rows]);
  return (
    <>
      <div className="row summary">
        <span role="status">{countOf(rows, !before)}</span>
        {count > 1 && (
          <span>
            <button aria-label="Previous change in this version" onClick={() => go((at - 1 + count) % count)}>
              <ChevronUp />
            </button>
            <button aria-label="Next change in this version" onClick={() => go((at + 1) % count)}>
              <ChevronDown />
            </button>
          </span>
        )}
      </div>
      <div className="page" ref={page} tabIndex={0} role="region" aria-label="The doc in this version">
        <article>
          {rows.map(({ block, kind }, index) => (
            <section key={index} className={"block" + (kind === "removed" ? " removed" : "")}>
              {kind !== "same" && (
                <span className={"gutter" + (kind === "new" ? " marked" : "")}>
                  <span>{kind === "new" ? "New" : "Out"}</span>
                </span>
              )}
              <Content html={block.html} doc={path} isFixed />
              {kind !== "same" && block.targets && <small>{block.targets.join(" · ")}</small>}
            </section>
          ))}
          {!rows.length && <p>This version is empty.</p>}
        </article>
      </div>
    </>
  );
}

interface Props {
  path: string;
  title: string;
  proof: Proof;
  /** Of the open doc. When it changes there is a new version. */
  hash: string;
  notify: (text: string) => void;
  close: () => void;
}
export function HistoryDialog({ path, title, proof, hash, notify, close }: Props) {
  const [versions, setVersions] = useState<Version[]>();
  const [chosen, choose] = useState("");
  const [shown, show] = useState<Shown & { id: string }>();
  const [error, setError] = useState("");
  const [isBusy, setBusy] = useState(false);

  useEffect(() => {
    let isCurrent = true;
    historyApi.list(path).then(
      ({ versions: found }) => {
        if (!isCurrent) return;
        setVersions(found);
        choose((id) => (found.some((one) => one.id === id) ? id : (found[0]?.id ?? "")));
      },
      (reason) => isCurrent && setError(message(reason)),
    );
    return () => {
      isCurrent = false;
    };
  }, [path, hash]);
  useEffect(() => {
    if (!chosen) return;
    let isCurrent = true;
    historyApi.version(path, chosen).then(
      (found) => isCurrent && show({ ...found, id: chosen }),
      (reason) => {
        if (!isCurrent) return;
        show(undefined);
        setError(message(reason));
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [path, chosen]);

  async function restore() {
    setBusy(true);
    setError("");
    try {
      await proof.restore(chosen);
      notify("Restored. The text it replaced is in History.");
      close();
    } catch (reason) {
      setError(message(reason));
      setBusy(false);
    }
  }

  const isShown = shown?.id === chosen;
  return (
    <Dialog title="History" kind="history" close={close}>
      <p className="about" translate="no">
        {title}
      </p>
      {error && <p role="alert">{error}</p>}
      {!versions && !error && <p role="status">Looking for versions…</p>}
      {versions?.length === 0 && <p>There are no versions of this doc yet.</p>}
      {!!versions?.length && (
        <div className="panes">
          <Versions
            versions={versions}
            chosen={chosen}
            choose={(id) => {
              setError("");
              choose(id);
            }}
          />
          <div className="version" aria-busy={!isShown}>
            {shown && <Changes key={shown.id} path={path} shown={shown} />}
          </div>
        </div>
      )}
      <div className="actions">
        <small>Galley keeps what it sees while it is open. The text that is there now is kept before another one replaces it.</small>
        <button onClick={close}>Done</button>
        {isShown && shown.doc.hash !== hash && (
          <button className="primary" disabled={isBusy} onClick={() => void restore()}>
            Restore this version
          </button>
        )}
      </div>
    </Dialog>
  );
}
