import { fillTemplate, todayIso } from "../core/templates.js";
import type { Doc } from "../core/types.js";
import { type DocStore, StoreError } from "./store.js";

/** Makes a doc, and the docs under it when the template is a set. Null when there is no such template. */
export async function createFromTemplate(store: DocStore, path: string, title: string, template: string): Promise<{ doc: Doc; under: string[] } | null> {
  const pages = fillTemplate(template, path, title, todayIso());
  if (!pages) return null;
  // Checked first, so a name that is taken doesn't leave half a set behind.
  for (const page of pages) {
    await store.locate(page.path); // Refuses a path that leads out of the folder, before anything looks at it.
    if (!(await store.isGone(page.path))) throw new StoreError("exists", `"${page.path}" already exists. Choose another name.`);
  }
  const [top, ...under] = pages;
  const doc = await store.create(top!.path, top!.markdown);
  for (const page of under) await store.create(page.path, page.markdown);
  return { doc, under: under.map((page) => page.path) };
}
