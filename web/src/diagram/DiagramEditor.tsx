import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { Redo2, Undo2 } from "lucide-react";
import { holdPage, onceFree } from "../address";
import { Dialog } from "../Dialogs";
import { diagramSvg } from "../images";
import { message } from "../model";
import type { Proof } from "../proof";
import { Drawing } from "./Drawing";
import { applyEdit, type Edit, type Selection } from "./edit";
import { locate, targetIn, type Target } from "./fence";
import { ArrowPanel, BoxPanel, DiagramPanel, GroupPanel } from "./Panels";
import { EditorTabs } from "./EditorTabs";
import { exists, nameOf } from "./naming";
import { isEmptyFlow, isFlow, isFlowchart, readFlow } from "./read";
import { saveDiagram, textOf } from "./save";
import SourceText from "./SourceText";
import { Starters } from "./Starters";
import { problemIn, useDrawing } from "./useDrawing";
import { useHistory } from "./useHistory";
import { CopyText, FileChange } from "./FileChange";
import "./diagram.css";

interface DiagramEditorProps {
  proof: Proof;
  /** The same doc where it is now. It may have moved since the editor opened. */
  proofNow: () => Proof;
  /** The doc's. */
  path: string;
  opened: Target;
  close: () => void;
}

const isBlank = (text: string) => !text.replace(/^[ \t]*%%.*$/gm, "").trim();

export default function DiagramEditor({ proof, proofNow, path, opened, close }: DiagramEditorProps) {
  const [target, setTarget] = useState(opened);
  const history = useHistory(opened.code);
  const { text } = history;
  const [selected, select] = useState<Selection | null>(null);
  const [from, setFrom] = useState<string | null>(null);
  const [tab, setTab] = useState<"click" | "text">("click");
  const [refusal, setRefusal] = useState("");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const [isLeaving, setLeaving] = useState(false);
  /** Where the reader wanted to go when the question came up. */
  const destination = useRef<() => void>(undefined);
  const area = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const focusWords = useRef(false);
  const drawing = useDrawing(text, path);
  const markdown = textOf(useSyncExternalStore(proof.subscribe, proof.snapshot));
  const place = useMemo(() => locate(markdown, target), [markdown, target]);
  const read = useMemo(() => (isFlowchart(text) ? readFlow(text) : null), [text]);
  const flow = read && isFlow(read) ? read : null;
  const isEmpty = flow ? isEmptyFlow(flow) : isBlank(text);
  const isText = tab === "text" || (!isEmpty && !read);
  const hasTabs = isEmpty ? isText : read !== null;
  const current = flow && selected && exists(flow, selected) ? selected : null;
  const isChanged = text !== target.code;

  useEffect(() => area.current?.focus(), []);
  useEffect(() => {
    if (!isChanged) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    const release = holdPage((next) => {
      destination.current = next;
      setLeaving(true);
    });
    return () => {
      window.removeEventListener("beforeunload", warn);
      release();
    };
  }, [isChanged]);
  // Nothing to lose here yet, so the editor follows the file.
  useEffect(() => {
    if (!isChanged && place.state === "changed") useTheirs();
  });
  useEffect(() => {
    if (!focusWords.current) return;
    focusWords.current = false;
    const field = panel.current?.querySelector<HTMLElement>("textarea, input, button");
    field?.focus();
    if (field instanceof HTMLTextAreaElement) field.select();
  });

  function useTheirs() {
    if (place.state !== "changed") return;
    setTarget(targetAt(place.index, place.code));
    history.write(place.code);
  }
  const targetAt = (index: number, code: string): Target => ({ ...targetIn(markdown, code, 0), at: index });

  function apply(edit: Edit, key?: string) {
    const result = applyEdit(text, edit);
    setRefusal(result.ok ? "" : result.reason);
    if (!result.ok) return;
    history.write(result.text, key);
    if (result.select) select(result.select);
    if (edit.do === "add") focusWords.current = true;
    if (edit.do === "delete-box" || edit.do === "delete-arrow") {
      select(null);
      area.current?.focus();
    }
  }

  function pick(next: Selection | null, isKeyboard: boolean) {
    setRefusal("");
    if (from !== null) {
      if (next?.kind === "box") apply({ do: "connect", from, to: next.id });
      if (next) setFrom(null);
      return;
    }
    select(next);
    if (!next) return;
    setTab("click");
    focusWords.current = isKeyboard;
  }

  /** Steps back one thing at a time, so Escape never throws work away by itself. */
  function leave() {
    if (from !== null) setFrom(null);
    else if (isChanged && !isLeaving) setLeaving(true);
    else if (!isChanged) close();
    else stay();
  }
  function stay() {
    destination.current = undefined;
    setLeaving(false);
  }
  function discard() {
    if (destination.current) onceFree(destination.current);
    close();
  }

  function key(event: KeyboardEvent) {
    const name = event.key.toLowerCase();
    if ((event.metaKey || event.ctrlKey) && (name === "z" || name === "y")) {
      event.preventDefault();
      setRefusal("");
      if (name === "y" || event.shiftKey) history.redo();
      else history.undo();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (from === null && current && !isLeaving) {
        area.current?.querySelector<SVGElement>(`[data-hit="${current.kind}"][data-id="${CSS.escape(current.id)}"]`)?.focus();
        select(null);
      } else leave();
    }
  }

  async function done() {
    if (!isChanged) return close();
    setBusy(true);
    setRefusal("");
    setFailure("");
    try {
      const problem = await diagramSvg(text, path).then(() => null, (error: unknown) => problemIn(text, error));
      if (problem) return setRefusal(`Not saved. Line ${problem.line}: ${problem.message}`);
      const latest = proofNow();
      const saved = await saveDiagram(latest, target, text);
      if (saved.state === "saved" || saved.state === "pending") close();
      else if (saved.state === "failed") setFailure(saved.reason);
      else if (latest !== proof) setFailure("The doc has moved, and this diagram was changed there too.");
    } catch (error) {
      setFailure(message(error));
    } finally {
      setBusy(false);
    }
  }

  const problem = drawing.problem && drawing.isCurrent ? drawing.problem : undefined;
  return (
    <Dialog title="Edit diagram" kind="diagram-editor" close={leave}>
      <div className="desk" onKeyDown={key}>
        <div className="tools">
          <button onClick={history.undo} disabled={!history.canUndo} aria-label="Undo" title="Undo">
            <Undo2 />
          </button>
          <button onClick={history.redo} disabled={!history.canRedo} aria-label="Redo" title="Redo">
            <Redo2 />
          </button>
          {hasTabs && <EditorTabs isText={isText} show={(next) => setTab(next ? "text" : "click")} />}
        </div>
        {!busy && <FileChange place={place} isChanged={isChanged} text={text} keep={() => place.state === "changed" && setTarget(targetAt(place.index, place.code))} take={useTheirs} />}
        <div className="halves">
          <Drawing
            picture={isEmpty ? undefined : drawing.picture}
            flow={flow}
            selected={current}
            from={from}
            area={area}
            pick={pick}
            remove={() => {
              if (current?.kind === "box") apply({ do: "delete-box", box: current.id });
              if (current?.kind === "arrow") apply({ do: "delete-arrow", arrow: current.id });
            }}
          />
          <div className="controls" ref={panel} id="diagram-controls" role={hasTabs ? "tabpanel" : "group"} aria-label={isText ? "Diagram text" : "Controls"}>
            {isEmpty && !isText && <Starters pick={(code) => history.write(code)} />}
            {isEmpty && !isText && flow && (
              <button className="secondary" onClick={() => apply({ do: "add", after: null })}>
                Start with one box
              </button>
            )}
            {isText && (
              <>
                <SourceText text={text} problem={problem?.line ?? null} describedBy="diagram-problem" change={(next) => history.write(next, "text")} />
                <p id="diagram-problem" role="status" className={problem && "problem"}>
                  {problem && `Line ${problem.line}: ${problem.message}`}
                </p>
              </>
            )}
            {!isText && !isEmpty && read && !flow && (
              <p>
                Line {"line" in read ? read.line : 1} of the text has a problem. <button onClick={() => setTab("text")}>Correct the text</button>
              </p>
            )}
            {!isText && flow && from !== null && (
              <>
                <p role="status">
                  Choose the box that the arrow from <strong>{nameOf(flow, from)}</strong> goes to.
                </p>
                <button className="secondary" onClick={() => setFrom(null)}>
                  Stop connecting
                </button>
              </>
            )}
            {!isText && !isEmpty && flow && from === null && (
              <>
                {current?.kind === "box" && <BoxPanel key={current.id} flow={flow} apply={apply} box={current.id} path={path} connect={() => (setFrom(current.id), area.current?.focus())} />}
                {current?.kind === "arrow" && <ArrowPanel key={current.id} flow={flow} apply={apply} arrow={current.id} />}
                {current?.kind === "group" && <GroupPanel flow={flow} apply={apply} group={current.id} />}
                {!current && <DiagramPanel flow={flow} apply={apply} />}
              </>
            )}
          </div>
        </div>
        {failure && (
          <div role="alert">
            Not saved. {failure} Try Done again, or copy your diagram’s text. <CopyText text={text} />
          </div>
        )}
        {refusal && (
          <div role="alert">
            {refusal}{" "}
            {flow && !isText && <button onClick={() => (setTab("text"), setRefusal(""))}>Open the text</button>}
          </div>
        )}
        <div className="actions">
          {isLeaving ? (
            <>
              <span role="alert">Discard your changes to this diagram?</span>
              <button autoFocus onClick={stay}>Keep editing</button>
              <button className="danger" onClick={discard}>
                Discard
              </button>
            </>
          ) : (
            <>
              <button disabled={busy} onClick={close}>
                Cancel
              </button>
              <button className="primary" disabled={busy || (isChanged && place.state !== "here")} onClick={() => void done()}>
                {busy ? "Saving…" : "Done"}
              </button>
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}
