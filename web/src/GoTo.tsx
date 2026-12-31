import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Cloud, FileText, Folder, FolderOpen, FolderTree, Library, Search, SlidersHorizontal } from "lucide-react";
import type { Arrangement } from "../../src/core/arrange";
import type { DocSummary } from "../../src/core/types";
import { Dialog, type Action } from "./Dialogs";
import { highlight } from "./LibrarySearch";
import { link } from "./model";
import type { Mirror, View } from "./mirror";
import { destinations, libraries, navigationQuery, type Destination } from "./navigation";
import "./go-to.css";

interface Props {
  docs: DocSummary[];
  root?: string;
  mirror: Mirror | null;
  view: View;
  arranged?: Arrangement;
  path: string;
  actions: Action[];
  open: (path: string) => void;
  close: () => void;
}

interface Browse {
  id: string;
  query: string;
  path: string;
  active?: string;
  toggle: (row: Destination) => void;
  open: (path: string) => void;
}

function Follow({ path, browse, folder, trail, children }: {
  path: string;
  browse: Browse;
  folder?: DocSummary;
  trail?: string;
  children: React.ReactNode;
}) {
  return (
    <a
      href={link(path)}
      className={trail ? "go-trail" : folder ? "open-folder" : "destination"}
      title={trail || path}
      aria-label={trail ? "Open containing folder " + trail : folder && "Open folder " + folder.title}
      aria-current={path === browse.path ? "page" : undefined}
      tabIndex={trail || (folder && browse.active === folder.path) ? 0 : -1}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.button) return;
        event.preventDefault();
        browse.open(path);
      }}
    >
      {children}
    </a>
  );
}

function Entry({ row, browse }: { row: Destination; browse: Browse }) {
  const { item, expanded, detail } = row;
  const { source, page, folder, title } = item;
  const Icon = page ? FileText : expanded ? FolderOpen : Folder;
  const toggle = () => browse.toggle(row);
  if (source) {
    return (
      <button className="tree-folder" tabIndex={-1} aria-expanded={expanded} onClick={toggle}>
        <ChevronRight />
        {source === "mine" ? <Library /> : <Cloud />}
        <span>{highlight(title, browse.query)}</span>
      </button>
    );
  }
  return (
    <>
      {expanded !== undefined && (
        <button className="tree-disclosure" tabIndex={-1} onClick={toggle}
          aria-label={(expanded ? "Collapse " : "Expand ") + title} aria-expanded={expanded}>
          <ChevronRight />
        </button>
      )}
      <Follow path={page?.path ?? folder} browse={browse}>
        <Icon />
        <span>{highlight(title, browse.query)}{detail && <small translate="no">{highlight(detail, browse.query)}</small>}</span>
        {!page && !item.children.length && <small>Empty</small>}
      </Follow>
      {page && folder && (
        <Follow path={folder} browse={browse} folder={page}>
          <Folder /><span>Open folder</span>
        </Follow>
      )}
    </>
  );
}

function Branches({ rows, browse, level = 1 }: { rows: Destination[]; browse: Browse; level?: number }) {
  return (
    <ul className="doc-tree" role={level === 1 ? "tree" : "group"} id={level === 1 ? browse.id : undefined}
      aria-label={level === 1 ? "Files and folders" : undefined}>
      {rows.map((row) => {
        const { path, title, source, page } = row.item;
        const selected = browse.active === path;
        return (
          <li key={path} role="treeitem" aria-level={level} aria-selected={selected} aria-expanded={row.expanded}
            aria-label={(source ? "" : page ? "Document " : "Folder ") + title + (row.detail ? ", " + row.detail : "")}
            id={browse.id + encodeURIComponent(path)}>
            <div className="tree-row" data-selected={selected || undefined} data-source={source}>
              <Entry row={row} browse={browse} />
            </div>
            {!!row.children.length && <Branches rows={row.children} browse={browse} level={level + 1} />}
          </li>
        );
      })}
    </ul>
  );
}

type Choice = Destination | Action;
const keyOf = (choice: Choice) => "item" in choice ? choice.item.path : choice.label;

function useChoices(props: Props) {
  const { docs, path, mirror, view, arranged, actions } = props;
  const [tools, switchTo] = useState(false);
  const [text, setText] = useState("");
  const query = navigationQuery(text, tools ? undefined : props.root);
  const [browsing, setBrowsing] = useState(new Set<string>());
  const [filtering, setFiltering] = useState(new Set<string>());
  const toggled = query ? filtering : browsing;
  const [choice, pin] = useState<string>();
  // Do not open a replacement if a different page or folder takes the selected path during sync.
  function identity(key: string) {
    const id = key.endsWith("/") ? mirror?.folderIds?.[key.slice(0, -1)] : mirror?.pageIds[key];
    return id ? key + "\0" + id : key;
  }
  const choose = (key: string) => pin(identity(key));
  const roots = useMemo(() => libraries(docs, mirror, view, arranged), [docs, mirror, view, arranged]);
  const tree = useMemo(() => destinations(roots, path, query, toggled), [roots, path, query, toggled]);
  const matches = actions.filter((action) => action.label.toLowerCase().includes(query));
  const items: Choice[] = tools ? matches : tree.rows;
  const preferred = tools ? matches[0] : tree.preferred;
  const selected = choice === undefined ? preferred : items.find((item) => identity(keyOf(item)) === choice);
  const active = selected && keyOf(selected);
  // Pin even the first suggestion to its path. A live refresh can remove it or change the order.
  useLayoutEffect(() => {
    if (choice === undefined && active !== undefined) choose(active);
  }, [active, choice]);
  function filter(value: string) {
    pin(undefined);
    setText(value);
    setFiltering(new Set());
  }
  function toggle(row: Destination) {
    const next = new Set(toggled);
    if (!next.delete(row.item.path)) next.add(row.item.path);
    if (query) setFiltering(next);
    else setBrowsing(next);
    choose(row.item.path);
  }
  function move(delta: number) {
    if (!items.length) return;
    const from = selected ? items.indexOf(selected) : delta > 0 ? -1 : 0;
    choose(keyOf(items[(from + items.length + delta) % items.length]!));
  }
  function sideways(row: Destination, right: boolean) {
    if (row.expanded === !right) toggle(row);
    else if (right && row.children.length) move(1);
    else if (!right && row.parent) choose(row.parent);
  }
  return { tools, switchTo, text, query, filter, toggle, move, sideways, selected, active, matches, tree, items };
}

function Modes({ tools, change }: { tools: boolean; change: (value: boolean) => void }) {
  return (
    <div className="views" role="group" aria-label="Go to">
      <button aria-pressed={!tools} onClick={() => change(false)}><FolderTree />Files &amp; folders</button>
      <button aria-pressed={tools} onClick={() => change(true)}><SlidersHorizontal />Actions</button>
    </div>
  );
}

function ActionList({ list, id, doc, run }: {
  list: Choices;
  id: string;
  doc?: DocSummary;
  run: (item: Action) => void;
}) {
  return (
    <>
      {doc && <p className="action-context">Current document <strong>{doc.title}</strong></p>}
      <div role="listbox" aria-label="Actions" id={id}>
        {list.matches.map((action) => (
          <button key={action.label} tabIndex={-1} role="option" aria-selected={list.active === action.label}
            id={id + encodeURIComponent(action.label)} onClick={() => run(action)}>
            {highlight(action.label, list.query)}
          </button>
        ))}
      </div>
    </>
  );
}

type Choices = ReturnType<typeof useChoices>;

function Filter({ list, input, id, descendant, activate }: {
  list: Choices;
  input: React.RefObject<HTMLInputElement | null>;
  id: string;
  descendant?: string;
  activate: (choice: Choice, folder: boolean) => void;
}) {
  const { text, tools, selected } = list;
  function navigate(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    const { key } = event;
    if (key === "Enter") {
      // Do not pass the key on to a button in the next dialog.
      event.preventDefault();
      if (selected && !event.repeat) activate(selected, event.shiftKey);
    } else if (key === "Escape" && text) {
      event.preventDefault();
      list.filter("");
    } else if (!event.shiftKey && (key === "ArrowUp" || key === "ArrowDown")) {
      event.preventDefault();
      list.move(key === "ArrowDown" ? 1 : -1);
    } else if (!text && selected && "item" in selected && (key === "ArrowLeft" || key === "ArrowRight")) {
      event.preventDefault();
      list.sideways(selected, key === "ArrowRight");
    }
  }
  const hint = tools ? "Find an action" : "Search by name or path";
  return (
    <label className="search">
      <Search />
      <input
        ref={input}
        type="search"
        role="combobox"
        placeholder={hint}
        aria-label={hint}
        aria-expanded="true"
        aria-haspopup={tools ? "listbox" : "tree"}
        aria-autocomplete="list"
        aria-controls={id}
        aria-activedescendant={descendant}
        value={text}
        onChange={(event) => list.filter(event.target.value)}
        onKeyDown={navigate}
      />
    </label>
  );
}

function Contents({ list, browse, doc, activate }: {
  list: Choices;
  browse: Browse;
  doc?: DocSummary;
  activate: (choice: Choice) => void;
}) {
  const { selected, tools, text } = list;
  const location = selected && "item" in selected && selected.location;
  const results = useRef<HTMLDivElement>(null);
  // Start a new filter at its ancestors, then reveal the best match if it is farther down.
  useLayoutEffect(() => {
    if (!results.current) return;
    results.current.scrollTop = 0;
    results.current.scrollLeft = 0;
  }, [list.query, tools]);
  return (
    <>
      <div className="destinations" ref={results}>
        {tools
          ? <ActionList list={list} id={browse.id} doc={doc} run={activate} />
          : <Branches rows={list.tree.branches} browse={browse} />}
        {!list.items.length && <p role="status">{tools ? "No actions found." : "No files or folders found. Try another name or path."}</p>}
      </div>
      {location && (
        <Follow path={location.path} trail={location.title} browse={browse}>
          <Folder /><span><bdi>{location.title}</bdi></span>
        </Follow>
      )}
      <small className="go-keys">
        <span><kbd>↑</kbd><kbd>↓</kbd> Move</span>
        {!tools && !text && <span><kbd>←</kbd><kbd>→</kbd> Collapse or expand</span>}
        <span><kbd>Enter</kbd> {tools ? "Run" : "Open"}</span>
      </small>
    </>
  );
}

export function GoTo(props: Props) {
  const list = useChoices(props);
  const { active, query, tools } = list;
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const descendant = active && id + encodeURIComponent(active);
  useLayoutEffect(() => {
    const item = descendant && document.getElementById(descendant);
    if (item) (item.querySelector(".tree-row") ?? item).scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [descendant, query, tools]);
  function open(path: string) {
    props.close();
    props.open(path);
  }
  function toggle(row: Destination) {
    list.toggle(row);
    input.current?.focus({ preventScroll: true });
  }
  function change(actions: boolean) {
    if (tools !== actions) list.filter("");
    list.switchTo(actions);
    input.current?.focus({ preventScroll: true });
  }
  function activate(choice: Choice, folder = false) {
    if ("run" in choice) {
      props.close();
      choice.run();
    } else if (choice.item.source) toggle(choice);
    else {
      const { item } = choice;
      const folderQuery = query.endsWith("/") && item.folder.toLowerCase().endsWith(query);
      open(item.folder && (folder || folderQuery) ? item.folder : item.path);
    }
  }
  const browse = { id, query, path: props.path, active, toggle, open };
  return (
    <Dialog title="Go to" kind="go-to" close={props.close}>
      <Modes tools={tools} change={change} />
      <Filter list={list} input={input} id={id} descendant={descendant} activate={activate} />
      <Contents list={list} browse={browse} doc={props.docs.find((doc) => doc.path === props.path)} activate={activate} />
    </Dialog>
  );
}
