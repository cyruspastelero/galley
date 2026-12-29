import { useEffect, useState } from "react";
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
import { tree } from "./tree";
import type { Views } from "./useViews";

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

function SpaceView({ props }: { props: Props }) {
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
        <DocTree items={items} root={state?.root ?? ""} path={path} select={select} marks={marks} isQuiet={!isCopyNoted(state?.root ?? "")} />
      </nav>
    </>
  );
}

function OwnView({ props }: { props: Props }) {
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
          <button aria-label="Push to Confluence" title="Push to Confluence" onClick={props.push}>
            <CloudUpload />
          </button>
        )}
        <button aria-label="New document" title="New document" onClick={props.create}>
          <Plus />
        </button>
      </div>
      <nav aria-label="Documents">
        {mirror && !docs.length && <p>Docs you make here stay on this computer.</p>}
        <DocTree items={tree(docs, { prefix: "" })} root={state?.root ?? ""} path={path} select={select} />
      </nav>
    </>
  );
}

export function Library(props: Props) {
  const [query, setQuery] = useState("");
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
          <SpaceView props={props} />
        ) : (
          <OwnView props={props} />
        )}
      </div>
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
