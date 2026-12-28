import type { RunningServer } from "../src/server/server.js";

/** Follows the link as the browser does, and returns the cookie it is given. */
export async function signIn(server: RunningServer): Promise<string> {
  const response = await fetch(server.browserLink(), { redirect: "manual" });
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}
