import { Script } from "node:vm";

/** Ordinary docs take a fraction of a second. */
const LIMIT_MS = 4000;
const CALL = new Script("work()");

/** Null when the work takes too long. It is stopped, even in the middle of a regular expression. */
export function withinLimit<T>(work: () => T, limitMs = LIMIT_MS): { value: T } | null {
  try {
    // The sandbox only provides the clock. `work` is our own function and runs as it would anywhere else.
    return { value: CALL.runInNewContext({ work }, { timeout: limitMs }) as T };
  } catch (error: unknown) {
    // The timeout error comes from the sandbox, so it is not an `instanceof` our own Error.
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ERR_SCRIPT_EXECUTION_TIMEOUT") return null;
    throw error;
  }
}
