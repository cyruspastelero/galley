import { useLayoutEffect, useRef } from "react";
import { defaultKeymap } from "@codemirror/commands";
import { EditorState, StateEffect, StateField, Transaction } from "@codemirror/state";
import { Decoration, EditorView, keymap, lineNumbers, type DecorationSet } from "@codemirror/view";

const showProblem = StateEffect.define<number | null>();
const problemLine = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, transaction) {
    for (const effect of transaction.effects) {
      if (!effect.is(showProblem)) continue;
      const { doc } = transaction.state;
      if (effect.value === null || effect.value > doc.lines) return Decoration.none;
      return Decoration.set([Decoration.line({ class: "problem-line" }).range(doc.line(effect.value).from)]);
    }
    return marks.map(transaction.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

interface SourceTextProps {
  text: string;
  problem: number | null;
  describedBy: string;
  change: (text: string) => void;
}

/** The diagram's own text. Undo belongs to the whole editor, so this has none of its own. */
export default function SourceText({ text, problem, describedBy, change }: SourceTextProps) {
  const root = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const latest = useRef(change);
  latest.current = change;
  // CodeMirror works with \n only. The doc keeps the line endings it has.
  const newline = useRef(/\r\n/.test(text) ? "\r\n" : "\n");
  const shown = text.replace(/\r\n?/g, "\n");
  useLayoutEffect(() => {
    const view = new EditorView({
      parent: root.current!,
      state: EditorState.create({
        doc: shown,
        extensions: [
          lineNumbers(),
          problemLine,
          EditorView.lineWrapping,
          keymap.of(defaultKeymap),
          EditorView.contentAttributes.of({ "aria-label": "Diagram text", "aria-describedby": describedBy }),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged || update.transactions.some((one) => one.annotation(Transaction.remote))) return;
            latest.current(update.state.doc.toString().replaceAll("\n", newline.current));
          }),
        ],
      }),
    });
    editor.current = view;
    return () => view.destroy();
  }, []);
  useLayoutEffect(() => {
    const view = editor.current!;
    const now = view.state.doc.toString();
    if (now === shown) return;
    // Replace only what differs, so the cursor stays where it was.
    let from = 0;
    while (from < Math.min(now.length, shown.length) && now[from] === shown[from]) from += 1;
    let after = 0;
    while (after < Math.min(now.length, shown.length) - from && now.at(-1 - after) === shown.at(-1 - after)) after += 1;
    view.dispatch({ changes: { from, to: now.length - after, insert: shown.slice(from, shown.length - after) }, annotations: Transaction.remote.of(true) });
  }, [shown]);
  useLayoutEffect(() => {
    editor.current!.dispatch({ effects: showProblem.of(problem) });
  }, [problem, shown]);
  return <div className="editor source" translate="no" ref={root} />;
}
