import type { Proof } from "../proof";
import { locate, replaceFence, type Place, type Target } from "./fence";

export const textOf = ({ draft, doc }: ReturnType<Proof["snapshot"]>) => draft?.text ?? doc?.markdown ?? "";

/** `pending`: the change is in the doc's draft, and the page says why the file is not written yet. */
export type Saved = { state: "saved" | "pending" } | Exclude<Place, { state: "here" }>;

const MOST_TRIES = 3;

/** Writes the diagram into the newest version of the doc, the same way as typing in the editor does. */
export async function saveDiagram(proof: Proof, target: Target, code: string): Promise<Saved> {
  for (let tries = 1; ; tries += 1) {
    await proof.refresh();
    const before = proof.snapshot();
    const markdown = textOf(before);
    const place = locate(markdown, target);
    if (place.state !== "here") return place;
    if (code === place.code) return { state: "saved" };
    proof.type(replaceFence(markdown, place.index, code));
    try {
      await proof.savedDocument();
      return { state: "saved" };
    } catch {
      // Only this diagram was in the draft, so it can go into the newer file instead.
      const { conflict } = proof.snapshot();
      if (!conflict || before.draft || tries === MOST_TRIES) return { state: "pending" };
      proof.resolve(false);
    }
  }
}
