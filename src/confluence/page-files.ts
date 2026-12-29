import { extname } from "node:path";
import type { Attachment, ConfluenceClient } from "./client.js";
import { bareAttachmentId, type Move } from "./fresh-links.js";
import { PICTURE_TYPES, PublishError } from "./publish.js";

const isSame = (a: Attachment, b: Attachment): boolean => a.id === b.id && a.name === b.name && a.fileId === b.fileId && a.version === b.version && a.size === b.size;

/** Names of files that are new or different since they were copied. A file that is gone loses nothing. */
export function changedSince(copied: readonly Attachment[], now: readonly Attachment[]): Attachment[] {
  return now.filter((file) => !copied.some((one) => isSame(one, file)));
}

/**
 * Splits what changed on the old page after the new one got the doc. The body of the new page may show the copies, so
 * a file that has a copy there is not sent again. Unless only its answer got lost: then the size is right.
 */
export function sortChanged(copied: readonly Attachment[], now: readonly Attachment[], fresh: readonly Attachment[]): { added: Attachment[]; changed: Attachment[] } {
  const isAdded = (file: Attachment): boolean => {
    const there = fresh.find(({ name }) => name === file.name);
    return !there || (!copied.some(({ id }) => id === file.id) && file.size !== null && there.size === file.size);
  };
  const different = changedSince(copied, now);
  return { added: different.filter(isAdded), changed: different.filter((file) => !isAdded(file)) };
}

/** Sends the files to the new page, and checks that they arrived. `check` runs right before each one is sent. */
export async function copyFiles(client: ConfluenceClient, from: string, to: string, files: readonly Attachment[], check: () => Promise<void>): Promise<Pick<Move, "files" | "attachments" | "names">> {
  for (const { id, name, note } of files) {
    // Also when an earlier try sent it: it may have changed since.
    const bytes = await client.download(from, id);
    await check();
    await client.upload(to, name, PICTURE_TYPES[extname(name).toLowerCase()] ?? "application/octet-stream", bytes, note);
  }
  const there = new Map((await client.allAttachments(to)).map((file) => [file.name, file]));
  const pairs = files.map((file) => {
    const copy = there.get(file.name);
    if (!copy || (file.size !== null && copy.size !== null && copy.size !== file.size)) throw new PublishError("cannot-replace", `"${file.name}" did not arrive whole on the new page.`);
    return [file, copy] as const;
  });
  return {
    files: new Map(pairs.map(([file, copy]) => [file.fileId, copy.fileId])),
    attachments: new Map(pairs.map(([file, copy]) => [bareAttachmentId(file.id), bareAttachmentId(copy.id)])),
    names: new Set(files.map(({ name }) => name)),
  };
}
