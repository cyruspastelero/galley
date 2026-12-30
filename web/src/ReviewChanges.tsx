import { useEffect, useState, useSyncExternalStore } from "react";
import { RequestError } from "./api";
import { samePage, type OriginalPage, type PageTarget } from "./confluence";
import { message } from "./model";
import { PageComparison } from "./PageComparison";
import type { Proof } from "./proof";
import { changedMessage, isCurrent, reviewSaved, type Review } from "./review";
import "./review-changes.css";

interface Props {
  proof: Proof;
  source?: OriginalPage;
  target?: PageTarget;
  mode: "update" | "replace";
  person: string;
  progress?: string;
  reloaded?: boolean;
  stale?: boolean;
  reload?: () => void;
  drop?: () => void;
  close: () => void;
  /** Makes a new page, when the linked one was deleted. */
  remake?: () => void;
  accept: (review: Review) => void;
}

/** Both workflows start here. For replacement the next step still requires its own approval. */
export function ReviewChanges({ proof, source, target, mode, person, progress, stale, reloaded, reload, drop, close, remake, accept }: Props) {
  const [attempt, retry] = useState(0);
  const [review, setReview] = useState<Review>();
  const [failure, fail] = useState<{ text: string; sourceChanged: boolean; isGone?: boolean }>();
  useSyncExternalStore(proof.subscribe, proof.snapshot);
  useEffect(() => {
    if (stale) return;
    const controller = new AbortController();
    const { signal } = controller;
    void reviewSaved(proof, mode, source, signal).then(
      (next) => {
        if (signal.aborted) return;
        if (target && !samePage(next.comparison.url, target)) {
          fail({ text: "The linked page changed. Close this review and check again.", sourceChanged: true });
        } else setReview(next);
      },
      (error) => {
        if (signal.aborted) return;
        const sourceChanged = error instanceof RequestError && error.code === "source-changed";
        fail({ text: sourceChanged ? "The source changed. Close this review and open it again." : message(error), sourceChanged, isGone: error instanceof RequestError && error.code === "page-gone" });
      },
    );
    return () => controller.abort();
  }, [proof, mode, source, target, stale, attempt]);

  function again() {
    setReview(undefined);
    fail(undefined);
    retry((previous) => previous + 1);
    reload?.();
  }
  const error = stale || (review && !isCurrent(proof, review)) ? changedMessage : failure?.text;
  const action = mode === "replace" ? "Review replacement" : source ? "Update original" : "Update page";
  return (
    <div className="page-review">
      {error ? <p role="alert">{error}</p> : review ? (
        <>
          <div className="review-context">
            {reloaded && <strong>Something changed. Review the latest version.</strong>}
            <span>{mode === "replace" ? "New page by " : "Updating as "}<strong>{person}</strong></span>
            <span translate="no">{[new URL(review.comparison.url).host, ...(source?.trail ?? [])].join(" / ")}</span>
          </div>
          <PageComparison comparison={review.comparison} />
        </>
      ) : <p role="status">Comparing with the current Confluence page…</p>}
      <div className="actions">
        {drop && <button className="drop" onClick={drop}>Drop the half-made page…</button>}
        <button disabled={!!progress} onClick={close}>Cancel</button>
        {failure?.isGone && remake ? <button className="primary" disabled={!!progress} onClick={remake}>Create a new page</button> : error ? !failure?.sourceChanged && <button className="primary" disabled={!!progress} onClick={again}>Review again</button> : review && (
          <button
            className="primary"
            type="button"
            disabled={!!progress}
            onKeyDown={(event) => event.repeat && event.preventDefault()}
            onClick={(event) => { if (event.detail <= 1 && isCurrent(proof, review)) accept(review); }}
          >
            {progress || action}
          </button>
        )}
      </div>
    </div>
  );
}
