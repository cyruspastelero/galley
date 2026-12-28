import { posix } from "node:path";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => ESCAPES[character] ?? character);
}

export type LinkTarget =
  | { kind: "web"; href: string }
  | { kind: "anchor"; slug: string }
  | { kind: "local"; path: string; fragment: string }
  | { kind: "unsafe" };

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    // Not percent-encoded; a literal "%" is allowed in file names.
    return text;
  }
}

/** Sorts a link by where it leads. Anything that is not web, mail, an anchor or a file in the folder is unsafe. */
export function classifyLink(url: string, docPath: string): LinkTarget {
  const trimmed = url.trim();
  if (/^(https?:|mailto:)/i.test(trimmed)) return { kind: "web", href: trimmed };
  if (trimmed.startsWith("#")) return { kind: "anchor", slug: decode(trimmed.slice(1)) };
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith("//") || trimmed.includes("\\")) return { kind: "unsafe" };
  const [rawPath = "", fragment = ""] = trimmed.split("#");
  const file = decode(rawPath.split("?")[0] ?? "");
  const path = file.startsWith("/") ? posix.normalize(file.slice(1)) : posix.normalize(posix.join(posix.dirname(docPath), file));
  return path === ".." || path.startsWith("../") ? { kind: "unsafe" } : { kind: "local", path, fragment: decode(fragment) };
}

export function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

export function slugify(text: string, used: Map<string, number>): string {
  const base = text.toLowerCase().trim().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-") || "section";
  const count = used.get(base) ?? 0;
  used.set(base, count + 1);
  return count === 0 ? base : `${base}-${count}`;
}
