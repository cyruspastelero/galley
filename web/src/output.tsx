import { useEffect, useRef, useState } from "react";
import { useCopy } from "./Copy";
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
  const [activation, setActivation] = useState(0);
  const dirty = !!draft || !!saving;

  useEffect(() => setActivation(0), [path]);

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

  function publish() {
    clipboard.close();
    setActivation((count) => count + 1);
  }
  const copy: typeof clipboard.copy = (...args) => {
    setActivation(0);
    return clipboard.copy(...args);
  };
  const kit = activation ? (
    <PublishPanel
      key={path}
      activation={activation}
      proof={proof}
      root={root}
      page={page}
      close={() => setActivation(0)}
    />
  ) : (
    clipboard.kit
  );

  return {
    copy,
    copyPlain,
    dirty,
    publish,
    page,
    kit,
    toast,
    notify,
    busy: clipboard.busy,
    copyPrimary: () => (dirty ? notify("Finish saving before copying.") : copy("confluence")),
    file: () => copyPlain(root.replace(/[\\/]$/, "") + "/" + path, "File path copied"),
  };
}
