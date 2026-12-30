import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { HttpError, SECURITY_HEADERS } from "./http.js";
import type { DocStore } from "./store.js";

export const PICTURE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
};
const APP_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

async function stream(response: ServerResponse, file: string, headers: Record<string, string>): Promise<void> {
  response.writeHead(200, { ...SECURITY_HEADERS, ...headers });
  await pipeline(createReadStream(file), response);
}

/** Pictures show in the page. Any other file downloads, so nothing in the folder can run as a page. */
export async function sendDocFile(response: ServerResponse, store: DocStore, path: string): Promise<void> {
  const content = await store.readFile(path);
  const type = PICTURE_TYPES[extname(path).toLowerCase()];
  response.writeHead(200, {
    ...SECURITY_HEADERS,
    "content-type": type ?? "application/octet-stream",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    "cache-control": "no-cache",
    ...(type ? {} : { "content-disposition": "attachment" }),
  });
  response.end(content);
}

export async function sendAppFile(response: ServerResponse, appRoot: string, urlPath: string): Promise<void> {
  const file = normalize(join(appRoot, urlPath === "/" ? "index.html" : urlPath));
  const type = APP_TYPES[extname(file)];
  const exists = file.startsWith(appRoot + sep) && type !== undefined && (await stat(file).then((info) => info.isFile(), () => false));
  if (!exists) throw new HttpError(404, "Not found.");
  const isHashed = urlPath.startsWith("/assets/");
  await stream(response, file, { "content-type": type, "cache-control": isHashed ? "public, max-age=31536000, immutable" : "no-cache" });
}
