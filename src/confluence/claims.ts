import { randomUUID } from "node:crypto";

/** One piece of work by one Galley. The app and the command line can run at the same time. */
export interface Claim {
  id: string;
  pid: number;
  startedAt: number;
}

/** Another program can get the number of one that crashed. */
const STALE_MS = 6 * 60 * 60_000;
const STARTED_AT = Date.now() - process.uptime() * 1000;
const ended = new Set<string>();

export const newClaim = (): Claim => ({ id: randomUUID(), pid: process.pid, startedAt: Date.now() });

/** Counts even when the note about it could not be removed. */
export const endClaim = ({ id }: Claim): void => void ended.add(id);

export function isAlive({ id, pid, startedAt }: Claim): boolean {
  if (pid === process.pid) return startedAt >= STARTED_AT && !ended.has(id);
  if (Date.now() - startedAt > STALE_MS) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}
