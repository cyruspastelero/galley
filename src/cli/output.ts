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

/** What could rewrite the screen is escaped, so whoever reads the JSON still gets the exact text. */
export function printJson(value: object): void {
  const text = JSON.stringify(value, null, 2);
  print(text.replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`));
}

export interface Problem {
  /** Stable, so an agent can act on it. Listed in the guide. */
  code: string;
  message: string;
  url?: string;
  /** What `--overwrite` needs once the reader agrees. */
  approval?: string;
  /** The command to run next. */
  next?: string;
}

export function describeError(error: unknown): Problem {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof PublishError) return { code: error.code, message, ...(error.url ? { url: error.url } : {}), ...(error.approval ? { approval: error.approval } : {}) };
  if (error instanceof UsageError) return { code: error.code, message, ...(error.next ? { next: error.next } : {}) };
  if (error instanceof StoreError) return { code: error.code, message };
  if (error instanceof ImportError || error instanceof SettingsError) return { code: "usage", message };
  if (error instanceof DrawioError) return { code: error.code, message };
  if (error instanceof ConfluenceError) return { code: error.code, message };
  const code = error instanceof Error && "code" in error ? String(error.code) : "";
  if (code === "ENOENT") return { code: "missing", message: "That file or folder does not exist." };
  if (code.startsWith("ERR_PARSE_ARGS")) return { code: "usage", message: "Check the command options. Run galley --help for usage." };
  if (code === "EACCES" || code === "EPERM") return { code: "failed", message: "Permission denied. Check file and folder permissions." };
  if (code === "EADDRINUSE") return { code: "failed", message: "The requested port is already in use." };
  return { code: "failed", message: "Galley could not finish that command." };
}
