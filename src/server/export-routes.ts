import type { ServerResponse } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { exportFolder, saveToFolder } from "./export.js";
import { HttpError, SECURITY_HEADERS, sendJson } from "./http.js";
import type { DocStore } from "./store.js";
import { zip } from "./zip.js";

const clean = (folder: string): string => folder.replace(/\/$/, "");

export async function sendZip(store: DocStore, folder: string, response: ServerResponse): Promise<void> {
  const { name, leftOut, contents } = await exportFolder(store, clean(folder));
  response.writeHead(200, {
    ...SECURITY_HEADERS,
    "content-type": "application/zip",
    "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${name}.zip`)}`,
    "cache-control": "no-store",
    "x-galley-left-out": String(leftOut.length),
  });
  await pipeline(zip(contents()), response);
}

/** A browser cannot write a folder, so Galley does, where downloads go. The page cannot choose another place. */
export async function saveFolder(store: DocStore, folder: string, response: ServerResponse): Promise<void> {
  const found = await exportFolder(store, clean(folder));
  const path = await saveToFolder(store, join(homedir(), "Downloads"), found).catch((error: unknown) => {
    const code = error instanceof Error && "code" in error ? error.code : "";
    if (code === "ENOENT" || code === "EACCES" || code === "EPERM") throw new HttpError(409, "Galley could not write to your Downloads folder. Download a ZIP file instead.");
    throw error;
  });
  sendJson(response, 200, { path, docs: found.docs, files: found.files, leftOut: found.leftOut.length });
}
