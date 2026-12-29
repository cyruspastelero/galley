import { PAGES, SETS, type SetSource } from "./template-sources.js";
import type { Note, Template } from "./types.js";

export const templates: Template[] = [
  ...PAGES.map(({ id, name, description }) => ({ id, name, description, pages: 1 })),
  ...SETS.map(({ id, name, description, under }) => ({ id, name, description, pages: under.length + 1 })),
];

export interface NewPage {
  path: string;
  markdown: string;
}

/** The doc, then the ones under it when the template is a set. Null when no template has that id. */
export function fillTemplate(id: string, path: string, title: string, today: string): NewPage[] | null {
  const name = title.replace(/\s+/g, " ").trim();
  const page = (source: string, target: string, heading: string): NewPage => {
    const body = PAGES.find((candidate) => candidate.id === source)?.body.replaceAll("{{today}}", today) ?? "";
    return { path: target, markdown: `# ${heading}\n${body ? `\n${body}` : ""}` };
  };
  const set: SetSource | undefined = SETS.find((candidate) => candidate.id === id);
  if (set) return [page(set.top, path, name), ...set.under.map((item) => page(item.page, `${folderUnder(path)}${item.file}.md`, `${name}: ${item.title}`))];
  return PAGES.some((candidate) => candidate.id === id) ? [page(id, path, name)] : null;
}

/** The pages under `payments.md` are in `payments/`, and those under `payments/index.md` are beside it. */
function folderUnder(path: string): string {
  return /(^|\/)index\.md$/i.test(path) ? path.replace(/index\.md$/i, "") : `${path.replace(/\.md$/i, "")}/`;
}

/** Instructions of a template that nobody replaced yet. They must not end up on a page. */
export function leftoverNote(markdown: string): Note | null {
  let fence = "";
  const lines = markdown.split("\n").flatMap((line, index) => {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1] ?? "";
    if (fence) {
      if (mark.startsWith(fence)) fence = "";
      return [];
    }
    fence = mark;
    return /_Write: [^_]+_/.test(line) ? [index + 1] : [];
  });
  if (lines.length === 0) return null;
  const where = lines.length === 1 ? `line ${lines[0]}` : `lines ${lines.slice(0, -1).join(", ")} and ${lines.at(-1)}`;
  return { level: "warning", message: `Instructions from the template are still on ${where}. Write your own text there, or delete the section.`, line: lines[0]! };
}

export function titleFromPath(path: string): string {
  const name = (path.split("/").pop() ?? path).replace(/\.md$/i, "").replace(/[-_]+/g, " ").trim();
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function todayIso(): string {
  const now = new Date();
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
}
