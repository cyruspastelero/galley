import { useEffect, useRef, useState } from "react";
import { useCopy } from "./Copy";
import { samePage, type OriginalPage, type PageTarget } from "./confluence";
import { route } from "./model";
import { PublishPanel, usePage } from "./Publish";
import type { useProof } from "./proof";

export function useOutput(
  { proof, doc, draft, saving, loadError }: ReturnType<typeof useProof>,
  root: string,
  path: string,
  canReview: boolean,
) {
  const [toast, setToast] = useState("");
  const timer = useRef<number>(undefined);
  const page = usePage(doc);
  const clipboard = useCopy(path, notify);
  const [panel, setPanel] = useState<{ path: string; activation: number; source?: OriginalPage; target?: PageTarget }>();
  const dirty = !!draft || !!saving;
  const [pending, reviewPage] = useState<PageTarget & { path: string }>();

  useEffect(() => setPanel(undefined), [path]);

  // The click can start on a different document. Wait for the destination and its fresh page lookup.
  useEffect(() => {
    if (!pending) return;
    if (route(location.hash) !== pending.path) return reviewPage(undefined);
    if (path !== pending.path) return;
    if ((!page.ready || page.refreshing) && !page.error && !loadError) return;
    reviewPage(undefined);
    const source = page.info?.source ?? undefined;
    const url = source?.url ?? page.info?.page?.url;
    if (!canReview || !page.ready || dirty || loadError || source?.isReplacing || !url || !samePage(url, pending) ||
        (source && source.pageId !== pending.pageId)) {
      return notify(page.error || loadError || "The document or page changed. Check again before reviewing.");
    }
    openPanel(source, pending);
  }, [pending, path, page.info, page.ready, page.refreshing, page.error, loadError, canReview, dirty]);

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

  function openPanel(source?: OriginalPage, target?: PageTarget) {
    clipboard.close();
    setPanel((previous) => ({ path, activation: (previous?.activation ?? 0) + 1, source, target }));
  }
  const copy: typeof clipboard.copy = (...args) => {
    setPanel(undefined);
    return clipboard.copy(...args);
  };
  const kit = panel?.path === path ? (
    <PublishPanel
      key={panel.source ? path + ":" + panel.activation : path}
      activation={panel.activation}
      target={panel.target}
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
    reviewPage,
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
