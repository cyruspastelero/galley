import { useEffect, useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { confluence, type Destination, type PageInfo } from "./confluence";
import { message } from "./model";

export interface Option {
  id: string;
  label: string;
  detail?: string;
}

interface PickerProps {
  name: string;
  label: string;
  options: Option[];
  selected?: Option;
  select: (option: Option) => void;
}

export function Picker({ name, label, options, selected, select }: PickerProps) {
  const list = useId();
  const [query, setQuery] = useState<string>();
  const [index, setIndex] = useState(0);
  const open = query !== undefined;
  const matches = options.filter((option) =>
    (option.label + " " + (option.detail ?? "")).toLowerCase().includes(query?.toLowerCase() ?? ""),
  );
  function choose(option: Option) {
    select(option);
    setQuery(undefined);
  }
  function search(text: string) {
    setQuery(text);
    setIndex(0);
  }
  function navigate(event: React.KeyboardEvent) {
    if (open && event.key === "Escape") {
      event.preventDefault(); // In a dialog, Escape would close that too.
      setQuery(undefined);
    }
    if (open && event.key === "Enter" && matches[index]) {
      event.preventDefault();
      choose(matches[index]);
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    if (!open) return search("");
    const next = (index + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % Math.max(1, matches.length);
    setIndex(next);
    document.getElementById(list + next)?.scrollIntoView({ block: "nearest" });
  }
  return (
    <div className="picker">
      <label>
        {label}
        <input
          name={name}
          role="combobox"
          autoComplete="off"
          aria-expanded={open}
          aria-controls={list}
          aria-autocomplete="list"
          aria-activedescendant={open && matches[index] ? list + index : undefined}
          placeholder={selected?.label ?? "Search " + label.toLowerCase()}
          value={query ?? selected?.label ?? ""}
          onFocus={() => search("")}
          onClick={() => {
            if (!open) search("");
          }}
          onBlur={() => setQuery(undefined)}
          onChange={(event) => search(event.target.value)}
          onKeyDown={navigate}
        />
        <ChevronDown />
      </label>
      {open && <Options label={label} list={list} index={index} matches={matches} choose={choose} />}
    </div>
  );
}

/** One for each site: a space of one can have the same number as a space of another. */
export function spaceKey(root: string, site: string) {
  return JSON.stringify(["galley-space", root, site]);
}

function lastSpace(root: string, site: string) {
  try {
    return localStorage.getItem(spaceKey(root, site));
  } catch {
    return null;
  }
}

const home: Option = { id: "", label: "Space home page" };

interface Props {
  site: string;
  root: string;
  suggestion: PageInfo["suggestedParent"];
  create: (destination: Destination) => void;
  /** Says beside the button where the page goes. */
  isSiteShown: boolean;
}

function ParentPicker({ site, space, suggestion, create, isSiteShown }: Omit<Props, "root"> & { space: Option }) {
  const [pages, setPages] = useState<Option[]>();
  const [parent, setParent] = useState<Option>(home);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    confluence.pages(space.id, site).then(
      ({ pages }) => {
        if (!active) return;
        const options = pages.map((page) => ({ id: page.id, label: page.title }));
        if (suggestion && suggestion.spaceId === space.id) {
          const suggested = options.find((option) => option.id === suggestion.pageId);
          const fallback = { id: suggestion.pageId, label: suggestion.path };
          if (!suggested) options.unshift(fallback);
          setParent(suggested ?? fallback);
        }
        setPages([home, ...options]);
      },
      (reason) => {
        if (active) setError(message(reason));
      },
    );
    return () => {
      active = false;
    };
  }, [site, space.id, suggestion?.pageId, attempt]);
  if (error)
    return (
      <p role="alert">
        {error} <button onClick={() => retry(attempt + 1)}>Reload pages</button>
      </p>
    );
  if (!pages) return <p role="status">Loading parent pages…</p>;
  return (
    <>
      <Picker label="Parent page" name="parent" options={pages} selected={parent} select={setParent} />
      {parent.id === suggestion?.pageId && <small>From {suggestion.path}</small>}
      {isSiteShown && <OnSite site={site} />}
      <button className="primary" onClick={() => create({ site, spaceId: space.id, parentId: parent.id })}>
        Create page
      </button>
    </>
  );
}

export function OnSite({ site }: { site: string }) {
  return (
    <p className="on-site">
      On <span translate="no">{site}</span>
    </p>
  );
}

export function DestinationPicker({ site, root, suggestion, create, isSiteShown }: Props) {
  const [spaces, setSpaces] = useState<Option[]>();
  const [space, setSpace] = useState<Option>();
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    confluence.spaces(site).then(
      ({ spaces }) => {
        if (!active) return;
        const options = spaces.map((item) => ({ id: item.id, label: item.name, detail: item.key }));
        const remembered = lastSpace(root, site);
        setSpaces(options);
        setSpace(
          options.find((item) => item.id === suggestion?.spaceId) ??
            options.find((item) => item.id === remembered) ??
            (options.length === 1 ? options[0] : undefined),
        );
        if (!options.length) setError("Ask your space admin for access, then reload.");
      },
      (reason) => {
        if (active) setError(message(reason));
      },
    );
    return () => {
      active = false;
    };
  }, [site, root, suggestion?.spaceId, attempt]);
  if (error)
    return (
      <p role="alert">
        {error} <button onClick={() => retry(attempt + 1)}>Reload spaces</button>
      </p>
    );
  if (!spaces) return <p role="status">Loading spaces…</p>;
  return (
    <>
      <Picker label="Space" name="space" options={spaces} selected={space} select={setSpace} />
      {space && <ParentPicker key={space.id} site={site} space={space} suggestion={suggestion} create={create} isSiteShown={isSiteShown} />}
    </>
  );
}

interface OptionsProps {
  label: string;
  list: string;
  index: number;
  matches: Option[];
  choose: (option: Option) => void;
}
function Options({ label, list, index, matches, choose }: OptionsProps) {
  return (
    <div role="listbox" id={list} aria-label={label}>
      {matches.map((option, position) => (
        <button
          type="button"
          key={option.id}
          role="option"
          aria-selected={position === index}
          id={list + position}
          tabIndex={-1}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => choose(option)}
        >
          {option.label}
          {option.detail && <small>{option.detail}</small>}
        </button>
      ))}
      {!matches.length && <p>No matches. Try another name.</p>}
    </div>
  );
}
