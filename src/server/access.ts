import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

/**
 * Any account on this computer can reach a localhost port, so only an app opened with the link gets in.
 * The key lasts as long as the server. It is not a cookie, because browsers send those to every port on a host.
 */
export class Access {
  readonly key = randomBytes(32).toString("base64url");

  allows(request: IncomingMessage, url: URL): boolean {
    // Pictures and event streams are the two things a browser cannot send a header with.
    const isHeaderless = url.pathname === "/api/events" || url.pathname.startsWith("/files/");
    const given = isHeaderless ? url.searchParams.get("key") : request.headers["x-galley"];
    return typeof given === "string" && this.matches(given);
  }

  private matches(given: string): boolean {
    // Hashing first gives timingSafeEqual the equal lengths it needs.
    const digest = (value: string): Buffer => createHash("sha256").update(value).digest();
    return timingSafeEqual(digest(given), digest(this.key));
  }
}
