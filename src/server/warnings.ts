const messages = {
  request: "Request failed.",
  watch: "Watching the docs folder failed.",
  history: "Old versions of your docs cannot be kept in .galley/history. Saving still works.",
  change: "A change could not be recorded in the history.",
  scan: "Some docs could not be recorded in the history.",
  sync: "Syncing with Confluence failed. Check the Confluence tab in Galley.",
  drawings: "The draw.io pictures could not be shown.",
  link: "The Confluence page link could not be updated.",
  order: "The saved order of the docs could not be read.",
  shutdown: "Galley could not close cleanly.",
};

const knownCodes = new Set([
  "EACCES", "EBUSY", "EEXIST", "EIO", "ELOOP", "EMFILE", "ENFILE", "ENOENT", "ENOSPC", "ENOTDIR", "EPERM", "EROFS",
  "ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "ETIMEDOUT", "wrong-account", "wrong-site", "not-connected",
]);

/** Messages, stack traces and even custom codes can contain document content or paths. */
export function warningText(operation: keyof typeof messages, error: unknown): string {
  const code: unknown = error instanceof Error ? Object.getOwnPropertyDescriptor(error, "code")?.value : undefined;
  const prefix = typeof code === "string" && knownCodes.has(code) ? `[${code}] ` : "";
  return prefix + messages[operation];
}

export function warn(operation: keyof typeof messages, error: unknown): void {
  process.stderr.write(`galley: warning: ${warningText(operation, error)}\n`);
}
