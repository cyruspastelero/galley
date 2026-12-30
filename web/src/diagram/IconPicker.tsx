import { Fragment, useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import { builtInIcons, type IconSet } from "../../../src/sketch/icons";
import { api } from "../api";
import { iconGroups, type IconItem } from "../../../src/sketch/catalogue";
import { findIcons, iconMarkup } from "./names";

/** Our icons, and the ones the reader keeps beside the docs. */
export function useIcons(path: string): IconSet {
  const [icons, setIcons] = useState(builtInIcons);
  useEffect(() => {
    let isOpen = true;
    void (async () => {
      const { icons: files } = await api.icons(path);
      const { withOwnIcons } = await import("../../../src/sketch/own-icons");
      if (isOpen && files.length) setIcons(withOwnIcons(files).icons);
    })().catch((error: unknown) => console.warn("Could not load your own icons, so only the built-in ones are listed.", error));
    return () => {
      isOpen = false;
    };
  }, [path]);
  return icons;
}

/** Every icon's markup is ours: `withOwnIcons` draws a reader's file again and keeps nothing else of it. */
export const Icon = ({ name, icons }: { name: string; icons: IconSet }) => (
  <svg className="ink" viewBox="0 0 64 64" aria-hidden dangerouslySetInnerHTML={{ __html: iconMarkup(name, icons) }} />
);

interface IconPickerProps {
  icons: IconSet;
  current: string | null;
  pick: (name: string | null) => void;
}

export function IconPicker({ icons, current, pick }: IconPickerProps) {
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const found = findIcons(query, icons);
  const choice = ({ name, use }: IconItem) => (
    <button key={name} title={use} aria-pressed={name === current} onClick={() => pick(name)}>
      <Icon name={name} icons={icons} />
      {name}
    </button>
  );
  useEffect(() => {
    root.current?.querySelector("input")?.focus({ preventScroll: true });
    root.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <div className="icons" ref={root}>
      <label className="search">
        <Search />
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search icons" aria-label="Search icons" />
      </label>
      <div role="group" aria-label="Icons">
        {current !== null && !query && <button onClick={() => pick(null)}>No icon</button>}
        {query.trim()
          ? found.map(choice)
          : iconGroups(found).map(({ title, items }) => (
              <Fragment key={title}>
                <h4>{title}</h4>
                {items.map(choice)}
              </Fragment>
            ))}
      </div>
      <p role="status">{found.length ? "" : "No icon for that. Try another word."}</p>
    </div>
  );
}
