import { useEffect, useState } from "react";
import {
  ChevronRight,
  CloudDownload,
  CloudUpload,
  FileText,
  Folder,
  FolderOpen,
  Keyboard,
  Moon,
  PanelLeft,
  Plus,
  Search,
  Sun,
} from "lucide-react";
import type { DocSummary, SearchResult } from "../../src/core/types";
import { api, type State } from "./api";
import { link, message } from "./model";
import { unread } from "./proof";

interface FolderNode {
  page?: DocSummary;
  folders: Map<string, FolderNode>;
  files: DocSummary[];
}
function tree(docs: DocSummary[]) {
  const root: FolderNode = { folders: new Map(), files: [] };
  for (const doc of docs) {
    let node = root;
    for (const part of doc.path.split("/").slice(0, -1)) {
      const child: FolderNode = node.folders.get(part) ?? { folders: new Map(), files: [] };
      node.folders.set(part, child);
      node = child;
    }
    node.files.push(doc);
  }
  attachPages(root, "");
  return root;
}

interface Props {
  state?: State;
  docs: DocSummary[];
  path: string;
  hide: () => void;
  select: () => void;
  create: () => void;
  bring: () => void;
  push: () => void;
  theme: () => void;
  dark: boolean;
  help: () => void;
}

function attachPages(node: FolderNode, prefix: string) {
  for (const [name, child] of node.folders) {
    const path = prefix + name;
    const sibling = node.files.find((file) => file.path === path + ".md");
    const index = child.files.find((file) => file.path === path + "/index.md");
    child.page = sibling ?? index;
    if (sibling) node.files = node.files.filter((file) => file !== sibling);
    else if (index) child.files = child.files.filter((file) => file !== index);
    attachPages(child, path + "/");
  }
}

function PageLink({ doc, props }: { doc: DocSummary; props: Props }) {
  const current = props.path === doc.path;
  return (
    <a
      href={link(doc.path)}
      title={doc.path}
      onClick={props.select}
      aria-current={current ? "page" : undefined}
    >
      <FileText />
      <span>{doc.title}</span>
      {!current && unread(props.state?.root ?? "", doc.path, doc.modifiedAt) && (
        <i aria-label="Unread" role="img" />
      )}
    </a>
  );
}

interface TreeProps {
  node: FolderNode;
  props: Props;
  prefix: string;
}

function Branch({ node, props, prefix, name }: TreeProps & { name: string }) {
  const [open, setOpen] = useState(true);
  const path = prefix + name + "/";
  useEffect(() => {
    if (props.path.startsWith(path) && props.path !== node.page?.path) setOpen(true);
  }, [props.path, path, node.page?.path]);
  const toggle = () => setOpen(!open);
  const hasChildren = node.files.length > 0 || node.folders.size > 0;
  const label = (open ? "Collapse " : "Expand ") + (node.page?.title ?? name);
  return (
    <div>
      {node.page ? (
        <div className="folder-page">
          {hasChildren && (
            <button onClick={toggle} aria-expanded={open} aria-label={label}>
              <ChevronRight />
            </button>
          )}
          <PageLink props={props} doc={node.page} />
        </div>
      ) : (
        <button aria-expanded={open} onClick={toggle}>
          <ChevronRight />
          {open ? <FolderOpen /> : <Folder />}
          <span translate="no">{name}</span>
        </button>
      )}
      {open && hasChildren && (
        <div className="branch">
          <Tree node={node} props={props} prefix={path} />
        </div>
      )}
    </div>
  );
}

function Tree({ node, props, prefix }: TreeProps) {
  return (
    <>
      {[...node.folders].map(([name, child]) => (
        <Branch key={name} name={name} node={child} props={props} prefix={prefix} />
      ))}
      {node.files.map((doc) => (
        <PageLink key={doc.path} props={props} doc={doc} />
      ))}
    </>
  );
}

function Results({ query, select, docs }: Pick<Props, "select" | "docs"> & { query: string }) {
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
        <a className="result" key={result.path} href={link(result.path)} onClick={select}>
          <span>{result.title}</span>
          <small translate="no">{result.path}</small>
          {result.matches[0] && <small>{result.matches[0].text}</small>}
        </a>
      ))}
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
      <div className="row folder-title">
        <strong translate="no" title={props.state?.root}>{props.state?.name || "Library"}</strong>
        <button aria-label="Import from Confluence" title="Import from Confluence" onClick={props.bring}>
          <CloudDownload />
        </button>
        <button aria-label="Push to Confluence" title="Push to Confluence" onClick={props.push}>
          <CloudUpload />
        </button>
        <button aria-label="New document" title="New document" onClick={props.create}>
          <Plus />
        </button>
      </div>
      <nav aria-label="Documents">
        {query.trim() ? (
          <Results key={query} query={query.trim()} docs={props.docs} select={props.select} />
        ) : (
          <Tree node={tree(props.docs)} props={props} prefix="" />
        )}
      </nav>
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
