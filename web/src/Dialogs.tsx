import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { api, type State } from "./api";
import { filePath, folderOf, message } from "./model";

export function Dialog({
  title,
  children,
  close,
  kind = "",
  locked = false,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  kind?: string;
  locked?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = ref.current!;
    element.showModal();
    (element.querySelector<HTMLElement>("[data-initial-focus]") ?? element.querySelector("input"))?.focus();
    return () => element.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={kind}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!locked) close();
      }}
      onClick={(event) => {
        if (!locked && event.target === ref.current) close();
      }}
    >
      <div>
        {kind !== "drawer" && (
          <div className="row">
            <h2>{title}</h2>
            <button disabled={locked} onClick={close} aria-label="Close">
              <X />
            </button>
          </div>
        )}
        {children}
      </div>
    </dialog>
  );
}

export type Operation = "new" | "rename" | "trash";
const titles = { new: "New document", rename: "Rename or move", trash: "Move to trash" };
interface OperationProps {
  mode: Operation;
  path: string;
  state: State;
  /** Where a new doc goes, unless the reader changes it. */
  folder?: string;
  /** Asks for the place in another way than by folder. It must hold an input named "folder". */
  place?: ReactNode;
  /** Where a deleted doc goes. */
  trash?: string;
  close: () => void;
  complete: (path: string) => void;
}

export function FileDialog({ mode, path, state, folder = folderOf(path), place, trash = ".galley/trash", close, complete }: OperationProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [template, setTemplate] = useState(state.templates.find((t) => t.id === "blank")?.id ?? "");
  async function submit(form: FormData) {
    const target = filePath(String(form.get("folder")), String(form.get("name")));
    if (mode !== "trash" && !target) {
      setError("Enter a file name and a relative folder such as plans/launch.");
      return;
    }
    setBusy(true);
    try {
      if (mode === "trash") {
        await api.trash(path);
        complete("");
      } else if (target) {
        const doc =
          mode === "new" ? await api.create(target, template || undefined) : await api.rename(path, target);
        complete(doc.path);
      }
    } catch (reason) {
      setError(message(reason));
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={titles[mode]}
      close={() => {
        if (!busy) close();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit(new FormData(event.currentTarget));
        }}
      >
        {mode === "trash" ? (
          <p>
            Move <strong translate="no">{path}</strong> to <code translate="no">{trash}</code>? You can
            restore it from that folder.
          </p>
        ) : (
          <FileFields
            mode={mode}
            path={path}
            state={state}
            folder={mode === "new" ? folder : folderOf(path)}
            place={place}
            template={template}
            setTemplate={setTemplate}
          />
        )}
        {error && <p role="alert">{error}</p>}
        <div className="actions">
          <button type="button" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button disabled={busy} className={mode === "trash" ? "danger" : "primary"}>
            {mode === "new" ? "Create document" : titles[mode]}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function Shortcuts({ close }: { close: () => void }) {
  return (
    <Dialog title="Keyboard shortcuts" close={close}>
      {[
        ["Go to a folder or file", "⌘ K"],
        ["Open a page’s folder in Go to", "⇧ Enter"],
        ["Edit or read", "⌘ E"],
        ["Copy for Confluence", "⌘ ⇧ C"],
        ["Next change", "N"],
        ["Previous change", "P"],
        ["Switch between Confluence and My docs", "V"],
        ["Move an item in the library", "⌥ ↑ ↓"],
        ["Move it into or out of a folder", "⌥ → ←"],
        ["Sync with Confluence now", "S"],
        ["Review changes for Confluence", "R"],
        ["Keyboard shortcuts", "?"],
      ].map(([label, key]) => (
        <p className="row" key={key}>
          {label}
          <kbd translate="no">{key}</kbd>
        </p>
      ))}
      <small>Use Ctrl in place of ⌘ and Alt in place of ⌥ on Windows and Linux.</small>
    </Dialog>
  );
}

export interface Action {
  label: string;
  run: () => void;
}

function FileFields({
  mode,
  path,
  state,
  folder,
  place,
  template,
  setTemplate,
}: Pick<OperationProps, "mode" | "path" | "state" | "folder" | "place"> & {
  template: string;
  setTemplate: (template: string) => void;
}) {
  return (
    <>
      <label>
        Name
        <input
          translate="no"
          name="name"
          required
          defaultValue={mode === "rename" ? path.split("/").pop() : ""}
        />
      </label>
      {place ?? (
        <label>
          Folder
          <input translate="no" name="folder" placeholder="Root folder" defaultValue={folder} />
        </label>
      )}
      {mode === "new" && (
        <label>
          Template
          <select value={template} onChange={(e) => setTemplate(e.target.value)}>
            {!state.templates.some((t) => t.id === "blank") && <option value="">Blank document</option>}
            {state.templates.map((t) => (
              <option value={t.id} key={t.id}>
                {t.pages > 1 ? `${t.name} (${t.pages} pages)` : t.name}
              </option>
            ))}
          </select>
          <small>{state.templates.find((t) => t.id === template)?.description}</small>
        </label>
      )}
    </>
  );
}
