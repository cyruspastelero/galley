import type { KeyboardEvent } from "react";

/** The same tabs as in the library. */
export function EditorTabs({ isText, show }: { isText: boolean; show: (isText: boolean) => void }) {
  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (!/^(Arrow(Left|Right)|Home|End)$/.test(event.key)) return;
    event.preventDefault();
    const next = event.key === "Home" ? false : event.key === "End" ? true : !isText;
    show(next);
    event.currentTarget.querySelectorAll<HTMLElement>("button")[next ? 1 : 0]?.focus();
  }
  return (
    <div className="views" role="tablist" aria-label="Way of editing" onKeyDown={move}>
      {[false, true].map((item) => (
        <button key={String(item)} role="tab" aria-selected={item === isText} aria-controls="diagram-controls" tabIndex={item === isText ? 0 : -1} onClick={() => show(item)}>
          {item ? "Text" : "Controls"}
        </button>
      ))}
    </div>
  );
}
