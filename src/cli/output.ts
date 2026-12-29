import { ConfluenceError } from "../confluence/client.js";
import { ImportError } from "../confluence/import.js";
import { PublishError } from "../confluence/publish.js";
import { SettingsError } from "../confluence/settings.js";
import { DrawioError } from "../drawio/file.js";
import { StoreError } from "../server/store.js";
import { UsageError } from "./usage.js";

/** Titles and messages can come from a Confluence page. Control and text-direction characters could rewrite the screen. */
export function printable(text: string): string {
  return text.replace(/[^\P{Cc}\n\t]|[\u202a-\u202e\u2066-\u2069]/gu, "");
}

/** `galley draw --icons | head` stops reading early, which is not a mistake. */
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") throw error;
  process.exit();
});

export function print(text: string): void {
  process.stdout.write(`${printable(text)}\n`);
}

export function printJson(value: object): void {
  print(JSON.stringify(value, null, 2));
}

export interface Problem {
  /** Stable, so an agent can act on it. Listed in the guide. */
  code: string;
  message: string;
  url?: string;
  /** What `--overwrite` needs once the reader agrees. */
  approval?: string;
}

export function describeError(error: unknown): Problem {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof PublishError) return { code: error.code, message, ...(error.url ? { url: error.url } : {}), ...(error.approval ? { approval: error.approval } : {}) };
  if (error instanceof StoreError || error instanceof UsageError) return { code: error.code, message };
  if (error instanceof ImportError || error instanceof SettingsError) return { code: "usage", message };
  if (error instanceof DrawioError) return { code: error.code, message };
  if (error instanceof ConfluenceError) return { code: "confluence", message };
  const code = error instanceof Error && "code" in error ? String(error.code) : "";
  if (code === "ENOENT") return { code: "missing", message: "That file or folder does not exist." };
  return { code: code.startsWith("ERR_PARSE_ARGS") ? "usage" : "failed", message };
}
