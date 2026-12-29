import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, CornerDownLeft, Search, X } from "lucide-react";
import { matchRange, MAX_SEARCH_RESULTS, searchExcerpt } from "../../src/core/search";
import type { LiveEdit } from "../../src/core/live";
import type { Doc, DocSummary, SearchResult } from "../../src/core/types";
import { api } from "./api";
import { CopyButton } from "./DocTree";
import { viewNames, viewOf, type Mirror } from "./mirror";
import { link, message } from "./model";
import { revealLiveLine } from "./Reader";
import { sessionFor, type useProof } from "./proof";
import type { TreeItem } from "./tree";
import type { Views } from "./useViews";
import "./library-search.css";

type Match = { line: number; needle: string } | { line: number; agent: string };
export type SelectDocument = (path: string, match?: Match) => void;

/** A single paragraph can fill several screens. Locate the word without rewriting the rendered Markdown. */
function revealPassage(block: Element, needle: string) {
  block.scrollIntoView({ block: "center" });
  const content = block.querySelector(":scope > div");
  const reader = block.closest(".reader");
  if (!content || !reader) return;
  const text = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  while (text.nextNode()) {
    const offsets = matchRange(text.currentNode.nodeValue ?? "", needle);
    if (!offsets) continue;
    const range = new Range();
    range.setStart(text.currentNode, offsets.start);
    range.setEnd(text.currentNode, offsets.end);
    const rect = range.getBoundingClientRect();
    if (rect.height) reader.scrollTop += rect.top - reader.getBoundingClientRect().top - (reader.clientHeight - rect.height) / 2;
    if (typeof Highlight === "undefined" || !CSS.highlights) return;
    CSS.highlights.set("galley-search", new Highlight(range));
    const clear = () => CSS.highlights.delete("galley-search");
    const timer = setTimeout(clear, 5000);
    return () => {
      clearTimeout(timer);
      clear();
    };
  }
}

/** Only an explicit choice scrolls the reader. A local link stays valid after the session ends. */
export function useReaderJump(
  path: string,
  { proof, doc, draft, loadError }: ReturnType<typeof useProof>,
  live: readonly LiveEdit[],
  notify: (text: string) => void,
): SelectDocument {
  const [target, jump] = useState<Match & { from: string; to: string; cached?: Doc }>();
  const clear = useRef<() => void>(undefined);
  // A cached page is fetched again on open, even when its content has not changed.
  useLayoutEffect(() => () => clear.current?.(), [doc?.path, doc?.hash]);
  useLayoutEffect(() => {
    if (!target) return;
    if ("agent" in target && !live.some((item) =>
      item.path === target.to && item.agent === target.agent && item.line === target.line && item.expiresAt > Date.now())) {
      return jump(undefined);
    }
    if (path !== target.to) {
      if (path !== target.from) jump(undefined);
      return;
    }
    if (loadError) return jump(undefined);
    if (doc?.path !== path || doc === target.cached) return;
    jump(undefined);
    if ("agent" in target) {
      if (draft) notify("Save your draft to see the agent’s position.");
      else if (!revealLiveLine(doc, target.line)) notify("Line " + target.line + " isn’t visible in the saved document.");
      return;
    }
    const line = doc.markdown.split("\n", target.line)[target.line - 1];
    if (!line?.toLowerCase().includes(target.needle)) return;
    const block = doc.blocks.findLastIndex((item) => item.line <= target.line);
    const element = document.querySelector(`.reader article > [data-block="${block}"]`);
    if (element) clear.current = revealPassage(element, target.needle);
  }, [target, path, doc, draft, loadError, live, notify]);
  return (to, match) => {
    clear.current?.();
    // Opening another doc paints its previous version first. Wait for useProof's fresh read.
    const cached = match && path !== to && proof.root ? sessionFor(proof.root, to).snapshot().doc : undefined;
    jump(match && { from: path, to, cached, ...match });
  };
}

interface Props {
  views: Views;
  path: string;
  select: SelectDocument;
  reference: (item: TreeItem) => void;
  children: ReactNode;
}

interface Answer {
  query: string;
  docs: DocSummary[];
  results: SearchResult[];
  error?: string;
}

function useResults(query: string, docs: DocSummary[]) {
  const [answer, setAnswer] = useState<Answer>();
  useEffect(() => {
    setAnswer(undefined);
    if (!query) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const { results } = await api.search(query);
        if (active) setAnswer({ query, docs, results });
      } catch (reason) {
        if (active) setAnswer({ query, docs, results: [], error: message(reason) });
      }
    }, 160);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, docs]);
  // An old path must never be opened while the next search is pending.
  return answer?.query === query && answer.docs === docs ? answer : undefined;
}

/** Follow the same parent page conventions as the document tree. */
export function parents(path: string, docs: Map<string, DocSummary>, mirror: Mirror | null) {
  const parts = path.split("/");
  const file = parts.pop();
  if (file === "index.md" && !docs.has(parts.join("/") + ".md")) parts.pop();
  let parent = "";
  if (mirror && parts[0] === mirror.folder) parent = parts.shift()!;
  return parts.map((part) => {
    parent = parent ? parent + "/" + part : part;
    return docs.get(parent + ".md")?.title ?? docs.get(parent + "/index.md")?.title ?? mirror?.folders[parent] ?? part;
  });
}

function excerpt({ title, matches }: SearchResult, needle: string) {
  const plain = (text: string) => text.replace(/[*_`]/g, "").trim().toLowerCase();
  let metadata: { line: number; preview: string } | undefined;
  for (const { text, line } of matches) {
    const content = text.replace(/^#{1,6}\s+/, "").replace(/^[-*+]\s+(?:\[[ xX]\]\s+)?/, "");
    const label = content.replace(/^title:\s*/i, "").replace(/^["']|["']$/g, "").replace(/\s+#+$/, "");
    if (plain(label) === plain(title)) continue;
    const preview = searchExcerpt(content, needle, Math.max(86, needle.length));
    if (!preview) continue;
    if (/^(?:status|title|tags|author|date):\s/i.test(text)) metadata ??= { line, preview };
    else return { line, preview };
  }
  return metadata;
}

export function highlight(text: string, needle: string) {
  const range = matchRange(text, needle);
  if (!range) return text;
  const { start, end } = range;
  return <>{text.slice(0, start)}<mark>{text.slice(start, end)}</mark>{text.slice(end)}</>;
}

interface ResultProps extends Omit<Props, "children"> {
  answer: Answer;
  active?: string;
  prefix: string;
}

function locations(results: SearchResult[], docs: Map<string, DocSummary>, mirror: Mirror | null) {
  const sources = new Set(results.map((result) => viewOf(result.path, mirror)));
  const single = sources.size === 1 ? viewNames[viewOf(results[0]!.path, mirror)] : "";
  const rows = results.map((result) => {
    const above = parents(result.path, docs, mirror);
    if (!single) above.unshift(viewNames[viewOf(result.path, mirror)]);
    return { ...result, trail: above.join(" / ") };
  });
  return { single, rows };
}

function Results({ answer, views, path, select, reference, active, prefix }: ResultProps) {
  const { results, query } = answer;
  const { mirror } = views;
  const docs = useMemo(() => new Map(answer.docs.map((doc) => [doc.path, doc])), [answer.docs]);
  const needle = query.toLowerCase();
  const { single, rows } = locations(results, docs, mirror);
  const removed = active && !rows.some((row) => row.path === active);
  return (
    <>
      <div className="search-summary" data-single={!!single || undefined}>
        <small role="status">{results.length === MAX_SEARCH_RESULTS && "Top "}{results.length} {results.length === 1 ? "result" : "results"}{single && " in " + single}</small>
        <small className="search-keys" aria-hidden="true"><ArrowUp /><ArrowDown /><CornerDownLeft />Open</small>
      </div>
      {removed && <p role="status">That result is no longer here. Choose another document.</p>}
      {rows.map((result, index) => {
        const doc = docs.get(result.path);
        const context = excerpt(result, needle);
        const { trail } = result;
        const inTitle = result.title.toLowerCase().includes(needle);
        const pathOnly = !context && !inTitle && !trail.toLowerCase().includes(needle);
        const duplicate = rows.some((other) => other !== result && other.title === result.title && other.trail === trail);
        const location = pathOnly || duplicate ? result.path : trail;
        return (
          <div className="result-row" key={result.path}>
            <a
              id={prefix + index}
              className="result"
              href={link(result.path)}
              title={result.path}
              aria-current={path === result.path ? "page" : undefined}
              data-active={active === result.path || undefined}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
                select(result.path, context && !inTitle ? { line: context.line, needle } : undefined);
              }}
            >
              <strong>{highlight(result.title, needle)}</strong>
              {location && <small>{inTitle ? location : highlight(location, needle)}</small>}
              {context && <small className="excerpt">{highlight(context.preview, needle)}</small>}
            </a>
            {doc && <CopyButton item={{ path: doc.path, title: doc.title, page: doc, folder: "", children: [] }} reference={reference} />}
          </div>
        );
      })}
    </>
  );
}

export function LibrarySearch({ children, ...props }: Props) {
  const [text, setText] = useState("");
  const query = text.trim();
  const input = useRef<HTMLInputElement>(null);
  const prefix = useId();
  const answer = useResults(query, props.views.docs);
  const [choice, choose] = useState<string>();
  const position = answer?.results.findIndex((item) => item.path === choice) ?? -1;
  const active = position >= 0 ? prefix + position : undefined;
  useLayoutEffect(() => {
    if (active) document.getElementById(active)?.scrollIntoView({ block: "nearest" });
  }, [active]);
  function change(value: string) {
    choose(undefined);
    setText(value);
  }
  // Opening a destination in Go to reveals it in the tree. Browsing or cancelling leaves search alone.
  useLayoutEffect(() => change(""), [props.views.destination]);
  function clear() {
    change("");
    input.current?.focus();
  }
  function navigate(event: React.KeyboardEvent) {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const { key } = event;
    if (key === "Escape" && text) {
      event.preventDefault();
      return clear();
    }
    const rows = answer?.results;
    if (!rows?.length || event.target !== input.current) return;
    if (key === "Enter") {
      event.preventDefault();
      if (choice !== undefined && !active) return;
      document.getElementById(active ?? prefix + "0")?.click();
    } else if (key === "ArrowDown" || key === "ArrowUp") {
      event.preventDefault();
      const start = position < 0 && key === "ArrowUp" ? 0 : position;
      choose(rows[(start + (key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]?.path);
    }
  }
  return (
    <>
      <div className="search" onKeyDown={navigate}>
        <Search />
        <input
          ref={input}
          type="search"
          aria-label="Search documents"
          placeholder="Search documents"
          aria-controls={query ? "library-view" : undefined}
          aria-activedescendant={active}
          value={text}
          onChange={(event) => change(event.target.value)}
        />
        {text && <button aria-label="Clear search" title="Clear search (Esc)" onClick={clear}><X /></button>}
      </div>
      {query ? (
        <nav id="library-view" className="search-results" aria-label="Search results" onKeyDown={navigate}>
          {!answer ? <p role="status">Searching…</p>
            : answer.error ? <p role="alert">{answer.error} Try searching again.</p>
            : !answer.results.length ? <p role="status">No results. Try a different title or phrase.</p>
            : <Results {...props} answer={answer} active={choice} prefix={prefix} />}
        </nav>
      ) : children}
    </>
  );
}
