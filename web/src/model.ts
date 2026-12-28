export interface Draft {
  text: string;
  base: string;
}

export function reconcile(draft: Draft, saved: string, hash: string): Draft | null {
  return draft.text === saved ? null : { text: draft.text, base: hash };
}

export function changes(previous: string[] | undefined, current: string[]) {
  if (!previous) return [];
  const counts = new Map<string, number>();
  for (const key of previous) counts.set(key, (counts.get(key) ?? 0) + 1);
  return current.flatMap((key, index) => {
    const count = counts.get(key) ?? 0;
    if (!count) return [index];
    counts.set(key, count - 1);
    return [];
  });
}

export function route(hash: string) {
  if (!hash.startsWith("#/")) return "";
  try {
    return decodeURIComponent(hash.slice(2));
  } catch {
    return "";
  }
}

export function link(path: string) {
  return "#/" + path.split("/").map(encodeURIComponent).join("/");
}

export function filePath(folder: string, name: string) {
  const file = name.trim();
  const parts = folder.trim() ? folder.trim().split("/") : [];
  parts.push(file);
  if (parts.some((part) => !part || /^\.{1,2}$|[/\\\x00-\x1f]/.test(part))) return null;
  return parts.join("/") + (/\.md$/i.test(file) ? "" : ".md");
}

export function folderOf(path: string) {
  return path.split("/").slice(0, -1).join("/");
}

export function message(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}
