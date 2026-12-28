import type { RunningServer } from "../src/server/server.js";

/** Reads the key out of the link, as the app does. */
export function keyOf(server: RunningServer): string {
  return new URL(server.link).hash.replace("#key=", "");
}
