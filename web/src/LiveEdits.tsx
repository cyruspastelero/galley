import { useId, useMemo, useState } from "react";
import { Activity as Pulse, ChevronDown, FileClock } from "lucide-react";
import type { LiveEdit } from "../../src/core/live";
import type { Activity } from "./live";
import { parents, type SelectDocument } from "./LibrarySearch";
import { viewNames, viewOf } from "./mirror";
import { link } from "./model";
import type { Views } from "./useViews";
import { useMedia } from "./workspace";
import "./live.css";

interface Props {
  activity: Activity;
  views: Views;
  path: string;
  select: SelectDocument;
  offline: boolean;
}

function retainFocus(item: HTMLAnchorElement | null) {
  if (!item) return;
  return () => {
    if (document.activeElement === item) item.closest(".live-edits")?.querySelector("button")?.focus({ preventScroll: true });
  };
}

function Entries({ activity, path, views: { docs, mirror }, select, offline }: Props) {
  const { live, recent } = activity;
  const index = useMemo(() => new Map(docs.map((doc) => [doc.path, doc])), [docs]);
  if (offline) return <p>Reconnecting to Galley…</p>;
  const saved = recent.filter((entry) => index.has(entry.path) && !live.some((edit) => edit.path === entry.path));
  if (!live.length && !saved.length) return (
    <p>No agents are reporting edits. Agents share their position with <code>galley live</code>. Recent saves appear here for a minute.</p>
  );
  function label(file: string) {
    const title = index.get(file)?.title ?? file.split("/").at(-1);
    const trail = parents(file, index, mirror);
    if (mirror || !trail.length) trail.unshift(viewNames[viewOf(file, mirror)]);
    return <><strong translate="no">{title}</strong><small translate="no" dir="auto">{trail.join(" / ")}</small></>;
  }
  const occurrences = new Map<string, number>();
  function entry({ agent, path: file, line }: LiveEdit) {
    const name = agent + "/" + file;
    const occurrence = occurrences.get(name) ?? 0;
    occurrences.set(name, occurrence + 1);
    const location = line === null ? "" : "Line " + line;
    const available = index.has(file);
    return (
      <a key={name + "/" + occurrence} ref={retainFocus} className="live-entry"
        href={available ? link(file) : undefined} aria-disabled={!available || undefined}
        aria-current={path === file ? "page" : undefined} title={[agent, file, location].filter(Boolean).join(" · ")}
        onClick={(event) => {
          if (!available || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          select(file, line ? { line, agent } : undefined);
        }}>
        <span className="live-by">
          <b translate="no">{agent}</b>
          {available ? location : "Waiting for file"}
        </span>
        {label(file)}
      </a>
    );
  }
  return (
    <>
      {live.map(entry)}
      {!!saved.length && (
        <div className="live-recent">
          <div><FileClock aria-hidden="true" />Changed on disk</div>
          {saved.map(({ path: file }) => (
            <a key={file} ref={retainFocus} href={link(file)} title={file} aria-current={path === file ? "page" : undefined}
              onClick={() => select(file)}>{label(file)}</a>
          ))}
        </div>
      )}
    </>
  );
}

export function LiveEdits(props: Props) {
  const id = useId();
  const [choice, choose] = useState<boolean>();
  const count = props.activity.live.length;
  const compact = useMedia("(max-height: 520px)");
  const expanded = choice ?? (count > 0 && !compact);
  const saved = props.activity.recent.length;
  const status = count ? count + " active" : saved ? saved + " recent" : "";
  return (
    <section className="live-edits" aria-label="Live edits" data-active={count > 0 || undefined}
      data-full={compact && expanded || undefined}>
      <button aria-label="Live edits" aria-expanded={expanded} aria-controls={id}
        onClick={() => choose(!expanded)} title="Agents report their own names and lines">
        <Pulse aria-hidden="true" />Live edits
        <span aria-live="polite" aria-atomic="true">{status}</span>
        <ChevronDown aria-hidden="true" />
      </button>
      <div className="live-list" id={id} hidden={!expanded}>
        {expanded && <Entries {...props} />}
      </div>
    </section>
  );
}
