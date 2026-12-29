import { useEffect, useRef, useState } from "react";
import { useCopy } from "./Copy";
import type { OriginalPage } from "./confluence";
import { PublishPanel, usePage } from "./Publish";
import type { useProof } from "./proof";

export function useOutput(
  { proof, doc, draft, saving }: ReturnType<typeof useProof>,
  root: string,
  path: string,
) {
  const [toast, setToast] = useState("");
  const timer = useRef<number>(undefined);
  const page = usePage(doc);
  const clipboard = useCopy(path, notify);
  const [panel, setPanel] = useState<{ path: string; activation: number; source?: OriginalPage }>();
  const dirty = !!draft || !!saving;

  useEffect(() => setPanel(undefined), [path]);

  function notify(text: string) {
    clearTimeout(timer.current);
    setToast(text);
    timer.current = window.setTimeout(() => setToast(""), 3500);
  }

  function copyPlain(text: string, success: string) {
    if (!navigator.clipboard) return notify("Open Galley on localhost to copy text.");
    navigator.clipboard.writeText(text).then(
      () => notify(success),
      () => notify("Allow clipboard access and try again."),
    );
  }

  function openPanel(source?: OriginalPage) {
    clipboard.close();
    setPanel((previous) => ({ path, activation: (previous?.activation ?? 0) + 1, source }));
  }
  const copy: typeof clipboard.copy = (...args) => {
    setPanel(undefined);
    return clipboard.copy(...args);
  };
  const kit = panel?.path === path ? (
    <PublishPanel
      key={panel.source ? path + ":" + panel.activation : path}
      activation={panel.activation}
      source={panel.source}
      proof={proof}
      root={root}
      page={page}
      close={() => setPanel(undefined)}
    />
  ) : (
    clipboard.kit
  );

  return {
    copy,
    copyPlain,
    dirty,
    publish: () => openPanel(),
    updateOriginal: (source: OriginalPage) => openPanel(source),
    page,
    kit,
    toast,
    notify,
    busy: clipboard.busy,
    copyPrimary: () => (dirty ? notify("Finish saving before copying.") : copy("confluence")),
    file: () => copyPlain(root.replace(/[\\/]$/, "") + "/" + path, "File path copied"),
  };
}
