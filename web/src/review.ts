import { RequestError } from "./api";
import { confluence, type OriginalPage } from "./confluence";
import type { Comparison } from "./PageComparison";
import type { Proof } from "./proof";

export interface Review {
  hash: string;
  comparison: Comparison;
}

export const changedMessage = "The document or Confluence page changed. Review the latest changes before continuing.";

export function isCurrent(proof: Proof, review: Review) {
  const snapshot = proof.snapshot();
  return !snapshot.draft && !snapshot.saving && !snapshot.loadError && snapshot.doc?.hash === review.hash;
}

export function requireCurrent(proof: Proof, review: Review) {
  if (!isCurrent(proof, review)) throw new RequestError(changedMessage, "plan-changed");
}

/** The server binds its approval to the remote version, saved text and pictures. Also check for pending local edits. */
export async function reviewSaved(proof: Proof, mode: "update" | "replace", source: OriginalPage | undefined, signal: AbortSignal) {
  const doc = await proof.savedDocument();
  signal.throwIfAborted();
  const comparison = await confluence.compare(doc.path, mode, source, signal);
  signal.throwIfAborted();
  const review = { comparison, hash: doc.hash };
  requireCurrent(proof, review);
  return review;
}
