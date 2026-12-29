import { useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import { findIcons, iconMarkup } from "./names";

/** Our own markup, drawn for this app. */
export const Icon = ({ name }: { name: string }) => <svg className="ink" viewBox="0 0 64 64" aria-hidden dangerouslySetInnerHTML={{ __html: iconMarkup(name) }} />;

interface IconPickerProps {
  current: string | null;
  pick: (name: string | null) => void;
}

export function IconPicker({ current, pick }: IconPickerProps) {
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const found = findIcons(query);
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
        {found.map(({ name, use }) => (
          <button key={name} title={use} aria-pressed={name === current} onClick={() => pick(name)}>
            <Icon name={name} />
            {name}
          </button>
        ))}
      </div>
      <p role="status">{found.length ? "" : "No icon for that. Try another word."}</p>
    </div>
  );
}
