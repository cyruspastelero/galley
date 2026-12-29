import { useEffect, useId, useRef, useState } from "react";
import { Check, FileText, Folder, Home, Search, X } from "lucide-react";
import type { DocSummary } from "../../src/core/types";
import { docsIn, type Mirror } from "./mirror";
import { tree, type TreeItem } from "./tree";
import "./choose-parent.css";

export interface Parent {
  id: string;
  remoteId?: string;
  label: string;
  detail: string;
  above: string[];
  kind: "Folder" | "Page" | "Home";
}

/** Only pages and real Confluence folders can be parents. A local directory alone cannot. */
export function parents(mirror: Mirror, docs: DocSummary[]): Parent[] {
  const items = tree(docsIn("confluence", docs, mirror), { ...mirror, prefix: mirror.folder + "/" });
  const choices: Parent[] = [{ id: "", label: "Top of the space", kind: "Home", above: [], detail: mirror.spaceName }];
  function collect(items: TreeItem[], above: string[]) {
    for (const { path, title, children, page } of items) {
      if (!page && !Object.hasOwn(mirror.folders, path)) {
        collect(children, above);
        continue;
      }
      const kind = page ? "Page" : "Folder";
      const remoteId = page ? mirror.pageIds[path] : mirror.folderIds?.[path];
      const detail = [kind, above.join(" / ")].filter(Boolean).join(" · ");
      choices.push({ id: path, remoteId, label: title, detail, above, kind });
      collect(children, [...above, title]);
    }
  }
  collect(items, []);
  // A folder should be easy to reach in a space with hundreds of pages.
  return choices.sort((a, b) => Number(a.kind === "Page") - Number(b.kind === "Page"));
}

const filters = ["All", "Folders", "Pages"] as const;
type Filter = typeof filters[number];

function results(options: Parent[], filter: Filter, query: string) {
  const words = query.trim().toLowerCase().split(/[\s/]+/).filter(Boolean);
  return options.filter((option) => {
    if (filter !== "All" && filter !== option.kind + "s") return false;
    const text = [option.label, ...option.above, option.id].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

interface Props {
  options: Parent[];
  selected?: Parent;
  select: (option?: Parent) => void;
  busy: boolean;
  foldersOnly?: boolean;
}

export function ChooseParent({ options, selected, select, busy, foldersOnly = false }: Props) {
  const list = useId();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("All");
  const [index, setIndex] = useState(() => Math.max(0, options.findIndex((option) => option.id === selected?.id)));
  const matches = results(options, filter, query);
  const current = matches[index];
  useEffect(() => {
    document.getElementById(list + index)?.scrollIntoView({ block: "nearest" });
  }, [list, index, query, filter]);

  function search(text: string, next = filter) {
    setFilter(next);
    setQuery(text);
    setIndex(0);
    select();
  }
  function choose(option: Parent, position: number) {
    setIndex(position);
    select(option);
  }
  function navigate(event: React.KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (current) choose(current, index);
    } else if (event.key === "Escape" && (query || selected)) {
      event.preventDefault();
      search("");
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (matches.length) setIndex((index + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
    }
  }
  return (
    <fieldset disabled={busy} className="choose-parent">
      <legend>{foldersOnly ? "Choose a folder" : "Choose a folder or parent page"}</legend>
      <div className="search">
        <Search />
        <input
          ref={input}
          type="text"
          autoFocus={foldersOnly && !window.matchMedia("(pointer: coarse)").matches}
          autoComplete="off"
          role="combobox"
          aria-label={foldersOnly ? "Search folders" : "Search folders and pages"}
          placeholder="Search by name or path"
          aria-autocomplete="list"
          aria-controls={list}
          aria-expanded={matches.length > 0}
          aria-activedescendant={current ? list + index : undefined}
          value={selected?.label ?? query}
          onFocus={(event) => event.target.select()}
          onChange={(event) => search(event.target.value)}
          onKeyDown={navigate}
        />
        {(query || selected) && (
          <button type="button" aria-label="Clear search" onClick={() => { search(""); input.current?.focus(); }}>
            <X />
          </button>
        )}
      </div>
      {!foldersOnly && (
        <div role="group" aria-label="Show destinations">
          {filters.map((name) => (
            <button type="button" key={name} aria-pressed={filter === name} onClick={() => { search(query, name); input.current?.focus(); }}>
              {name}
            </button>
          ))}
        </div>
      )}
      <div id={list} role="listbox" aria-label={foldersOnly ? "Folders" : "Destinations"}>
        {matches.map((option, position) => {
          const Icon = option.kind === "Home" ? Home : option.kind === "Folder" ? Folder : FileText;
          return (
            <button
              key={option.id}
              id={list + position}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={option === selected}
              data-active={position === index}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(option, position)}
            >
              <Icon />
              <span>{option.label}<small>{option.detail}</small></span>
              {option === selected && <Check />}
            </button>
          );
        })}
      </div>
      {!matches.length && <p role="status">{filter === "All" ? "No matches. Try another name or path." : "No matches. Try a different name or choose All."}</p>}
    </fieldset>
  );
}
