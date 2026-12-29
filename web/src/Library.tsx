import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  CloudDownload,
  CloudUpload,
  Keyboard,
  Moon,
  PanelLeft,
  Plus,
  Search,
  Sun,
} from "lucide-react";
import type { SearchResult } from "../../src/core/types";
import { api, type State } from "./api";
import { DocTree, type Mark } from "./DocTree";
import { docsIn, placeOf } from "./mirror";
import { link, message } from "./model";
import { isCopyNoted } from "./proof";
import { SpaceHeader, SpaceSetup, ViewTabs } from "./Space";
import { tree, type TreeItem } from "./tree";
import { ReferenceDialog } from "./References";
import type { Views } from "./useViews";

const WIDTH_KEY = "galley-library-width";
const DEFAULT_WIDTH = 264;
const NARROWEST = 240;
const WIDEST = 640;
const available = () => Math.max(NARROWEST, Math.min(WIDEST, Math.floor(window.innerWidth / 2)));

function savedWidth() {
  try {
    const width = Number(localStorage.getItem(WIDTH_KEY));
    if (Number.isInteger(width) && width >= NARROWEST && width <= WIDEST) return width;
  } catch {
    // A browser with storage disabled can still resize the library.
  }
  return DEFAULT_WIDTH;
}

/** Only the desktop library takes space from the reader. The drawer keeps its own size. */
export function DesktopLibrary({ children }: { children: ReactNode }) {
  const [preferred, remember] = useState(savedWidth);
  const [maximum, setMaximum] = useState(available);
  const [dragged, drag] = useState<number>();
  const pointer = useRef<{ id: number; offset: number }>(undefined);
  const clamp = (size: number) => Math.max(NARROWEST, Math.min(maximum, Math.round(size)));
  const width = clamp(dragged ?? preferred);
  useEffect(() => {
    const measure = () => setMaximum(available());
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  function choose(size: number) {
    const next = clamp(size);
    remember(next);
    try {
      localStorage.setItem(WIDTH_KEY, String(next));
    } catch {
      // Keep the chosen width while this library is open.
    }
  }
  function stop() {
    pointer.current = undefined;
    drag(undefined);
  }
  return (
    <div className="desktop-library" style={{ width }}>
      {children}
      <div
        className="library-divider"
        role="separator"
        aria-label="Resize library"
        aria-orientation="vertical"
        aria-controls="library-view"
        aria-valuemin={NARROWEST}
        aria-valuemax={maximum}
        aria-valuenow={width}
        aria-valuetext={width + " pixels"}
        title="Drag or use the arrow keys to resize. Double-click to reset."
        tabIndex={0}
        onDoubleClick={() => choose(DEFAULT_WIDTH)}
        onKeyDown={(event) => {
          const keys: Record<string, number> = { ArrowLeft: width - 16, ArrowRight: width + 16, Home: NARROWEST, End: maximum };
          if (!Object.hasOwn(keys, event.key)) return;
          event.preventDefault();
          choose(keys[event.key]!);
        }}
        onPointerDown={(event) => {
          if (event.button !== 0 || pointer.current) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          pointer.current = { id: event.pointerId, offset: event.clientX - width };
        }}
        onPointerMove={(event) => {
          if (pointer.current?.id === event.pointerId) drag(event.clientX - pointer.current.offset);
        }}
        onPointerUp={(event) => {
          if (pointer.current?.id !== event.pointerId) return;
          choose(event.clientX - pointer.current.offset);
          stop();
        }}
        onLostPointerCapture={stop}
        onPointerCancel={stop}
      />
    </div>
  );
}

interface Props {
  state?: State;
  views: Views;
  path: string;
  hide: () => void;
  select: (path: string) => void;
  create: () => void;
  bring: () => void;
  push: () => void;
  theme: () => void;
  dark: boolean;
  help: () => void;
}

function Results({ query, select, views }: Pick<Props, "select" | "views"> & { query: string }) {
  const { docs, mirror } = views;
  const [results, setResults] = useState<SearchResult[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const timer = setTimeout(
      () =>
        api.search(query).then(
          (data) => {
            if (active) setResults(data.results);
          },
          (reason) => {
            if (active) setError(message(reason));
          },
        ),
      160,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, docs]);
  if (error) return <p role="alert">{error} Try searching again.</p>;
  if (!results) return <p>Searching…</p>;
  if (!results.length) return <p>No results. Try a different title or phrase.</p>;
  return (
    <>
      {results.map((result) => (
        <a className="result" key={result.path} href={link(result.path)} onClick={() => select(result.path)}>
          <span>{result.title}</span>
          <small translate="no">{placeOf(result.path, mirror)}</small>
          {result.matches[0] && <small>{result.matches[0].text}</small>}
        </a>
      ))}
    </>
  );
}

interface TreeView {
  props: Props;
  reference: (item: TreeItem) => void;
}

function SpaceView({ props, reference }: TreeView) {
  const { views, path, select, state } = props;
  const { mirror, docs } = views;
  if (!mirror) return <SpaceSetup views={views} />;
  const marks = new Map<string, Mark>(mirror.changes.map((change) => [change.path, "changed"]));
  for (const conflict of mirror.conflicts) marks.set(conflict.path, "conflict");
  const items = tree(docsIn("confluence", docs, mirror), { ...mirror, prefix: mirror.folder + "/" });
  return (
    <>
      <SpaceHeader views={views} review={props.push} create={props.create} />
      <nav aria-label="Documents">
        <DocTree items={items} root={state?.root ?? ""} path={path} select={select} reference={reference} marks={marks} isQuiet={!isCopyNoted(state?.root ?? "")} />
      </nav>
    </>
  );
}

function OwnView({ props, reference }: TreeView) {
  const { views, path, select, state } = props;
  const { mirror } = views;
  const docs = docsIn("mine", views.docs, mirror);
  return (
    <>
      <div className="row folder-title">
        <strong translate="no" title={state?.root}>
          {state?.name || "Library"}
        </strong>
        <button aria-label="Import from Confluence" title="Import from Confluence" onClick={props.bring}>
          <CloudDownload />
        </button>
        {!mirror && (
          <button aria-label="Push to Confluence" title="Push to Confluence" disabled={views.running} onClick={props.push}>
            <CloudUpload />
          </button>
        )}
        <button aria-label="New document" title="New document" onClick={props.create}>
          <Plus />
        </button>
      </div>
      <nav aria-label="Documents">
        {mirror && !docs.length && <p>Docs you make here stay on this computer.</p>}
        <DocTree items={tree(docs, { prefix: "" })} root={state?.root ?? ""} path={path} select={select} reference={reference} />
      </nav>
    </>
  );
}

export function Library(props: Props) {
  const [query, setQuery] = useState("");
  const [target, reference] = useState<TreeItem>();
  return (
    <aside className="library">
      <div className="brand row">
        <svg width="25" height="26" viewBox="0 0 25 26" fill="none" aria-hidden="true">
          <path d="M2 2v22h5M8 4h15M8 10h11M8 16h15M12 23h7" stroke="currentColor" strokeWidth="2.7" />
        </svg>
        Galley
        <button onClick={props.hide} aria-label="Hide library">
          <PanelLeft />
        </button>
      </div>
      <label className="search">
        <Search />
        <input
          type="search"
          aria-label="Search documents"
          placeholder="Search documents"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <ViewTabs
        view={props.views.view}
        show={(view) => {
          setQuery("");
          props.views.showView(view);
        }}
      />
      <div className="view" id="library-view" role="tabpanel" aria-labelledby={"view-" + props.views.view}>
        {query.trim() ? (
          <nav aria-label="Search results">
            <Results key={query} query={query.trim()} views={props.views} select={props.select} />
          </nav>
        ) : props.views.view === "confluence" ? (
          <SpaceView props={props} reference={reference} />
        ) : (
          <OwnView props={props} reference={reference} />
        )}
      </div>
      {props.state && target && <ReferenceDialog state={props.state} item={target} views={props.views} close={() => reference(undefined)} />}
      <footer className="row">
        <button onClick={props.help}>
          <Keyboard />
          Shortcuts
        </button>
        <button aria-label={props.dark ? "Use light mode" : "Use dark mode"} onClick={props.theme}>
          {props.dark ? <Sun /> : <Moon />}
        </button>
      </footer>
    </aside>
  );
}
