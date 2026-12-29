import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ExternalLink, TriangleAlert } from "lucide-react";
import { pageUrl } from "./confluence";
import { pageDiff, wordChanges, type DiffRow, type Part } from "./page-diff";
import "./page-comparison.css";

export interface Comparison {
  before: string;
  after: string;
  beforeTitle: string;
  afterTitle: string;
  version: number;
  url: string;
  notes: string[];
  approval: string;
}

const PAGE_SIZE = 240;
type Difference = ReturnType<typeof pageDiff>;
type Position = { page: number; change?: number };

function Summary({ diff }: { diff: Difference }) {
  return (
    <div className="comparison-counts" role="status">
      {!diff.starts.length && "No title or text changes"}
      {diff.titleChanged && <span>Title changed</span>}
      {diff.added > 0 && <span className="comparison-add">+{diff.added} added</span>}
      {diff.removed > 0 && <span className="comparison-remove">−{diff.removed} removed</span>}
    </div>
  );
}

function Columns({ version, url }: Pick<Comparison, "version" | "url">) {
  const left = "Confluence v" + version;
  return (
    <div className="comparison-columns" role="row">
      <div role="columnheader">
        <span className="comparison-remove" aria-hidden="true">−</span>
        {pageUrl(url) ? <a href={url} target="_blank" rel="noreferrer">{left} <ExternalLink /></a> : left}
      </div>
      <div role="columnheader"><span className="comparison-add" aria-hidden="true">+</span>Proposed</div>
    </div>
  );
}

function Cell({ side, row, parts }: { side: "before" | "after"; row: DiffRow; parts?: Part[] }) {
  const number = side === "before" ? row.left : row.right;
  const changed = row.change !== undefined;
  if (number === undefined) return <div role="cell" className="comparison-gap" data-side={side} />;
  const label = number === 0 ? "Title" : String(number);
  return (
    <div role="cell" aria-colindex={side === "before" ? 1 : 2} data-side={side}>
      <span className="comparison-number">{label}</span>
      <span className="comparison-sign">
        {changed && (side === "before" ? "−" : "+")}
      </span>
      <span data-text="" dir="auto">
        {parts ? parts.map((part, index) => part.changed ? <mark key={index}>{part.text}</mark> : part.text) : row[side]}
      </span>
    </div>
  );
}

const Row = memo(function Row({ row, active }: { row: DiffRow; active: boolean }) {
  const parts = row.change !== undefined ? wordChanges(row) : undefined;
  return (
    <div role="row" data-comparison-row="" data-change={row.change} data-active={active || undefined} data-title={row.left === 0 || undefined}>
      <Cell side="before" row={row} parts={parts?.removed} />
      <Cell side="after" row={row} parts={parts?.added} />
    </div>
  );
});

function Changes({ count, current, step }: { count: number; current?: number; step: (delta: number) => void }) {
  if (!count) return null;
  return (
    <div className="comparison-controls">
      <span aria-live="polite">{current === undefined ? (count === 1 ? "1 change" : count + " changes") : (current + 1) + " of " + count}</span>
      {count > 1 && <button type="button" aria-label="Previous change" title="Previous change" onClick={() => step(-1)}><ChevronUp /></button>}
      <button type="button" aria-label="Next change" title="Next change" onClick={() => step(1)}><ChevronDown /></button>
    </div>
  );
}

function Review({ comparison }: { comparison: Comparison }) {
  const { beforeTitle, afterTitle, before, after, notes } = comparison;
  const diff = useMemo(() => pageDiff(beforeTitle, afterTitle, before, after), [beforeTitle, afterTitle, before, after]);
  const [position, move] = useState<Position>({ page: 0 });
  const { page, change } = position;
  const pane = useRef<HTMLDivElement>(null);
  const start = page * PAGE_SIZE;
  const rows = diff.rows.slice(start, start + PAGE_SIZE);
  const selected = change === undefined ? undefined : diff.starts[change];
  function step(delta: number) {
    const count = diff.starts.length;
    const from = change ?? diff.starts.findLastIndex((index) => index < start);
    const next = (from + (change === undefined && delta < 0 ? 0 : delta) + count) % count;
    move({ page: Math.floor(diff.starts[next]! / PAGE_SIZE), change: next });
  }
  useLayoutEffect(() => {
    const view = pane.current!;
    const active = view.querySelector<HTMLElement>("[data-active]");
    view.scrollTop = active ? Math.max(0, active.offsetTop - Math.max(48, view.clientHeight / 3)) : 0;
  }, [position, selected]);
  return (
    <section className="page-comparison" aria-label="Page comparison">
      <div className="comparison-summary">
        <Summary diff={diff} />
        <Changes count={diff.starts.length} current={change} step={step} />
      </div>
      {notes.length > 0 && (
        <div role="note" aria-label="Review notes" className="comparison-notes" data-level="warning" tabIndex={0}>
          <TriangleAlert />
          <div>{notes.map((note, index) => <div key={index}>{note}</div>)}</div>
        </div>
      )}
      <div ref={pane} className="comparison-scroll" role="region" tabIndex={0} aria-label="Page changes">
        <div role="table" aria-label="Title and Markdown">
          <Columns version={comparison.version} url={comparison.url} />
          {rows.map((row, index) => <Row key={index + start} row={row} active={index + start === selected} />)}
        </div>
        {diff.rows.length === 1 && <div className="comparison-empty">No body text</div>}
      </div>
      {diff.rows.length > PAGE_SIZE && (
        <div className="comparison-controls comparison-pages">
          <span aria-live="polite">Rows {start + 1}–{start + rows.length} of {diff.rows.length}</span>
          <button type="button" aria-label="Previous rows" disabled={!page} onClick={() => move({ page: page - 1 })}><ChevronLeft /></button>
          <button type="button" aria-label="Next rows" disabled={start + rows.length >= diff.rows.length} onClick={() => move({ page: page + 1 })}><ChevronRight /></button>
        </div>
      )}
    </section>
  );
}

export function PageComparison({ comparison }: { comparison: Comparison }) {
  return <Review key={comparison.approval} comparison={comparison} />;
}
