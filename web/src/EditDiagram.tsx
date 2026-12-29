import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { Doc } from "../../src/core/types";
import { targetIn, type Target } from "./diagram/fence";
import type { Proof } from "./proof";

const DiagramEditor = lazy(() => import("./diagram/DiagramEditor"));
const MARK = "data-edit-diagram";

/** A doc's HTML comes as text, so its diagrams get their button after it is in the page. */
export function addEditButtons(content: HTMLElement) {
  for (const diagram of content.querySelectorAll<HTMLElement>(".diagram[data-asset]")) {
    if (diagram.querySelector(`[${MARK}]`)) continue;
    const button = document.createElement("button");
    button.className = "secondary";
    button.textContent = "Edit diagram";
    button.setAttribute(MARK, "");
    diagram.prepend(button);
  }
}

/** Opens the editor from any of those buttons, and comes back to the same one. */
export function useDiagramEditor(doc: Doc, proof: Proof, proofNow: () => Proof) {
  const [editing, edit] = useState<{ target: Target; index: string }>();
  const last = useRef<string>(undefined);
  function open(clicked: Element) {
    const index = clicked.closest(`[${MARK}]`)?.closest<HTMLElement>(".diagram")?.dataset["asset"];
    const asset = doc.assets.find((one) => String(one.index) === index);
    if (!index || !asset) return;
    const count = doc.assets.filter((one) => one.kind === "diagram" && one.code === asset.code && one.index < asset.index).length;
    last.current = index;
    edit({ index, target: targetIn(doc.markdown, asset.code, count) });
  }
  useEffect(() => {
    if (editing || last.current === undefined) return;
    document.querySelector<HTMLElement>(`.diagram[data-asset="${last.current}"] [${MARK}]`)?.focus({ preventScroll: true });
    last.current = undefined;
  }, [editing]);
  const dialog = editing && (
    <Suspense>
      <DiagramEditor proof={proof} proofNow={proofNow} path={doc.path} opened={editing.target} close={() => edit(undefined)} />
    </Suspense>
  );
  return { open, dialog };
}
