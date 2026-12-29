import { useLayoutEffect, useRef } from "react";
import { EditorView, lineNumbers, keymap, highlightActiveLine } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { syntaxHighlighting, defaultHighlightStyle, HighlightStyle } from "@codemirror/language";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState, Transaction } from "@codemirror/state";

// Reuse the Markdown tags exposed by CodeMirror, without inheriting its colour rules.
const markdownStyle = HighlightStyle.define(
  defaultHighlightStyle.specs.flatMap(({ tag }) =>
    [tag].flat().map((token) => {
      switch (String(token)) {
        case "heading":
        case "strong":
          return { tag: token, color: "var(--ink)", fontWeight: "600" };
        case "emphasis":
          return { tag: token, fontStyle: "italic" };
        case "strikethrough":
          return { tag: token, textDecoration: "line-through" };
        case "link":
        case "url":
        case "string":
        case "keyword":
          return { tag: token, color: "var(--link)" };
        case "meta":
        case "comment":
        case "contentSeparator":
          return { tag: token, color: "var(--muted)" };
        default:
          return { tag: token, color: "var(--ink)" };
      }
    }),
  ),
);

interface Props {
  value: string;
  onChange: (text: string) => void;
  cursor: { line: number };
}

export default function Editor({ value, onChange, cursor }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  useLayoutEffect(() => {
    const view = new EditorView({
      parent: root.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          history(),
          highlightActiveLine(),
          markdown(),
          EditorView.lineWrapping,
          syntaxHighlighting(markdownStyle),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          EditorView.contentAttributes.of({ "aria-label": "Markdown source" }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !update.transactions.some((tr) => tr.annotation(Transaction.remote))) {
              onChange(update.state.doc.toString());
            }
          }),
        ],
      }),
    });
    editor.current = view;
    return () => view.destroy();
  }, [onChange]);
  useLayoutEffect(() => {
    const view = editor.current!;
    if (value !== view.state.doc.toString()) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: value },
        // Undo must never turn another writer's update into a local edit and autosave over it.
        annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
      });
    }
  }, [value]);
  useLayoutEffect(() => {
    const view = editor.current!;
    const anchor = view.state.doc.line(Math.max(1, Math.min(cursor.line, view.state.doc.lines))).from;
    view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: "center" }) });
    view.focus();
  }, [cursor]);
  return <div className="editor" translate="no" ref={root} />;
}
