import type { IncomingMessage, ServerResponse } from "node:http";
import { ConfluenceError } from "../confluence/client.js";
import { ImportError } from "../confluence/import.js";
import { PublishError } from "../confluence/publish.js";
import { SettingsError } from "../confluence/settings.js";
import { StoreError, type StoreErrorCode } from "./store.js";

const MAX_BODY_BYTES = 5 * 1024 * 1024;
/** Publishing sends the pictures along with the request. */
export const MAX_PUBLISH_BYTES = 60 * 1024 * 1024;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const STATUS: Record<StoreErrorCode, number> = { invalid: 400, missing: 404, exists: 409, conflict: 409, unreadable: 422 };

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code = "",
    /** The sites to choose from, when the reader has to say which one. */
    readonly sites: readonly string[] = [],
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export const SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "same-origin",
};

function hostnameOf(value: string): string | null {
  return URL.canParse(value) ? new URL(value).hostname : null;
}

/** Stops other websites, and domains rebound to 127.0.0.1, from reaching the docs through the reader's browser. */
export function assertLocalRequest(request: IncomingMessage): void {
  const host = hostnameOf(`http://${request.headers.host ?? ""}`);
  if (host === null || !LOCAL_HOSTS.has(host)) throw new HttpError(403, "Galley only answers on localhost.");
  const { origin } = request.headers;
  if (origin !== undefined && !LOCAL_HOSTS.has(hostnameOf(origin) ?? "")) {
    throw new HttpError(403, "Galley does not answer other websites.");
  }
}

export async function readJson(request: IncomingMessage, limit = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, `That is over the limit of ${limit / 1024 / 1024} MB.`);
    chunks.push(chunk);
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (typeof body === "object" && body !== null && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  throw new HttpError(400, "The request body must be a JSON object.");
}

export function requireString(source: Record<string, unknown>, field: string): string {
  const value = source[field];
  if (typeof value !== "string") throw new HttpError(400, `"${field}" is required.`);
  return value;
}

export function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { ...SECURITY_HEADERS, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

export function sendError(response: ServerResponse, error: unknown): void {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  if (error instanceof HttpError) return sendJson(response, error.status, { error: error.message, ...(error.code ? { code: error.code } : {}), ...(error.sites.length ? { sites: error.sites } : {}) });
  if (error instanceof ImportError) return sendJson(response, 400, { error: error.message });
  if (error instanceof StoreError) {
    return sendJson(response, STATUS[error.code], { error: error.message, ...(error.current ? { current: error.current } : {}) });
  }
  if (error instanceof PublishError) return sendJson(response, 409, { error: error.message, code: error.code, url: error.url, ...(error.approval ? { approval: error.approval } : {}) });
  if (error instanceof ConfluenceError) return sendJson(response, 502, { error: error.message, code: error.code });
  if (error instanceof SettingsError) return sendJson(response, 400, { error: error.message });
  process.stderr.write(`galley: request failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  sendJson(response, 500, { error: "Galley could not finish that. The terminal running it has the details." });
}
