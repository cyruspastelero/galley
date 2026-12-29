/** Reports describe where an agent is working. They never establish who saved a version. */
export interface LiveEdit {
  agent: string;
  path: string;
  /** One-based Markdown line, including frontmatter. Null means the whole document. */
  line: number | null;
  /** Unix time in milliseconds. */
  expiresAt: number;
}

export const LIVE_TTL_MS = 120_000;
export const MAX_LIVE_EDITS = 64;

export function isAgentName(value: unknown): value is string {
  return typeof value === "string" && value.length <= 48 && value.trim() === value &&
    /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._()+#-]*$/u.test(value);
}

export function isLine(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function isLiveEdit(value: unknown): value is LiveEdit {
  if (!value || typeof value !== "object") return false;
  const { agent, path, line, expiresAt } = value as Partial<LiveEdit>;
  return isAgentName(agent) && (line === null || isLine(line)) &&
    typeof expiresAt === "number" && Number.isSafeInteger(expiresAt) && expiresAt > 0 &&
    typeof path === "string" && /\.md$/i.test(path) && !/^[a-z]:[\\/]|[\\\p{Cc}]/iu.test(path) &&
    path.split("/").every((part) => part && !part.startsWith(".") && part !== "node_modules");
}
