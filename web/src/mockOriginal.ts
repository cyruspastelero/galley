import type { Doc } from "../../src/core/types";
import type { OriginalPage } from "./confluence";
import { replacementPending } from "./mockReplace";

type Source = Pick<OriginalPage, "url" | "pageId" | "site" | "spaceId" | "trail">;
const copies = new Map<string, Source & { hash: string; title: string; version: number }>();

export function rememberSource(doc: Doc, source: Source) {
  copies.set(doc.path, { ...source, title: doc.title, hash: doc.hash, version: 1 });
}

export function sourceOf(doc: Doc | undefined): OriginalPage | undefined {
  const copy = doc && copies.get(doc.path);
  if (!doc || !copy) return;
  const { hash, ...source } = copy;
  const key = [source.site, source.pageId, source.version, doc.hash].join(":");
  return { ...source, key, isCurrent: hash === doc.hash, isReplacing: replacementPending() };
}

export function updatedSource(doc: Doc, url: string) {
  const copy = copies.get(doc.path);
  if (!copy) throw new Error("Missing original for " + doc.path);
  const pageId = url === copy.url ? copy.pageId : url.split("/").at(-1)!;
  copies.set(doc.path, { ...copy, title: doc.title, url, pageId, hash: doc.hash, version: copy.version + 1 });
}
