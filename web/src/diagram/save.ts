import type { Proof } from "../proof";
import { locate, replaceFence, type Place, type Target } from "./fence";

export const textOf = ({ draft, doc }: ReturnType<Proof["snapshot"]>) => draft?.text ?? doc?.markdown ?? "";

/** `pending`: the change is in the doc's draft, and the page says why the file is not written yet. */
export type Saved = { state: "saved" | "pending" } | { state: "failed"; reason: string } | Exclude<Place, { state: "here" }>;

const MOST_TRIES = 3;

/** Writes the diagram into the newest version of the doc, the same way as typing in the editor does. */
export async function saveDiagram(proof: Proof, target: Target, code: string): Promise<Saved> {
  for (let tries = 1; ; tries += 1) {
    await proof.refresh();
    const before = proof.snapshot();
    // The doc was moved or deleted, or cannot be reached. The text stays in the diagram editor.
    if (before.loadError) return { state: "failed", reason: before.loadError };
    const markdown = textOf(before);
    const place = locate(markdown, target);
    if ("code" in place && place.code === code && !before.draft) return { state: "saved" };
    if (place.state !== "here") return place;
    proof.type(replaceFence(markdown, place.index, code));
    try {
      await proof.savedDocument();
      return { state: "saved" };
    } catch {
      // Only this diagram was in the draft, so it can go into the newer file instead.
      const { conflict, draft, failure } = proof.snapshot();
      if (!draft && !failure) return { state: "saved" };
      if (!conflict) {
        proof.replaceDraft(before.draft);
        return { state: "failed", reason: failure ?? "The file could not be written." };
      }
      if (before.draft || tries === MOST_TRIES) return { state: "pending" };
      proof.resolve(false);
    }
  }
}
