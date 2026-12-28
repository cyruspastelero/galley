import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

const TICKET_LIFETIME_MS = 60_000;

function newSecret(): string {
  return randomBytes(32).toString("base64url");
}

/** Hashing first gives timingSafeEqual the equal lengths it needs. */
function matches(given: string, secret: string): boolean {
  const digest = (value: string): Buffer => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(given), digest(secret));
}

/** Browsers send a cookie to every port on localhost, so each server names its own. */
function cookieName(request: IncomingMessage): string {
  return `galley-${request.socket.localPort}`;
}

/**
 * Anyone with an account on this computer can reach a localhost port. Only a browser given the link gets in.
 * The key lasts as long as the server and is never written to disk.
 */
export class Session {
  readonly key = newSecret();
  private readonly tickets = new Map<string, number>();

  /** Other accounts can see the address passed to the browser in the process list, so it works once and not for long. */
  issueTicket(): string {
    const ticket = newSecret();
    this.tickets.set(ticket, Date.now() + TICKET_LIFETIME_MS);
    return ticket;
  }

  /** Returns the cookie to set, or null if the link is not good. */
  open(request: IncomingMessage, given: string): string | null {
    if (!matches(given, this.key) && !this.useTicket(given)) return null;
    return `${cookieName(request)}=${this.key}; Path=/; HttpOnly; SameSite=Strict`;
  }

  isOpen(request: IncomingMessage): boolean {
    const prefix = `${cookieName(request)}=`;
    const cookies = (request.headers.cookie ?? "").split(";").map((cookie) => cookie.trim());
    return cookies.some((cookie) => cookie.startsWith(prefix) && matches(cookie.slice(prefix.length), this.key));
  }

  private useTicket(given: string): boolean {
    const expiresAt = this.tickets.get(given);
    this.tickets.delete(given);
    return expiresAt !== undefined && Date.now() < expiresAt;
  }
}
