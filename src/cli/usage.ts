/** The command was typed wrong, or something it needs is not set up. The message says what to do. */
export class UsageError extends Error {
  constructor(
    message: string,
    readonly code: "usage" | "not-connected" | "needs-from" | "changed-meanwhile" | "not-running" | "failed" = "usage",
    /** The command to run next. */
    readonly next?: string,
  ) {
    super(message);
  }
}
