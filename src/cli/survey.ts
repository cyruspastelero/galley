import { isTool, NEEDS, survey, type Survey, type SurveyPage } from "../confluence/survey.js";
import { count } from "./locate.js";
import { print, printable, printJson } from "./output.js";

/** What needs work in a folder of docs. Changes nothing, and asks Confluence nothing unless the reader wants the authors. */
export async function surveyCommand(folder: string, isJson: boolean, hasAuthors = false): Promise<void> {
  const say = (line: string): void => void process.stderr.write(`${printable(line)}\n`);
  const found = await survey(folder, new Date(), hasAuthors ? { say } : undefined);
  if (isJson) return printJson(found);
  report(found);
}

function report({ folder, diagrams, limits, counts, pages, similarTitles, sameText, singles, emptyFolders, authors }: Survey): void {
  print(`${count(pages.length, "page", "pages")} in ${folder}`);
  const tools = Object.entries(diagrams.byTool).map(([tool, amount]) => `${tool} ${amount}`);
  const unread = diagrams.unread ? `. ${count(diagrams.unread, "page", "pages")} could not be looked at` : "";
  print(`Old diagrams left: ${diagrams.left}${tools.length ? ` (${tools.join(", ")})` : ""}. Pictures to look at: ${diagrams.pictures}${unread}`);
  for (const need of NEEDS) if (counts[need]) print(`  ${need.padEnd(13)} ${counts[need]}`);
  const apps = new Set(authors?.people.flatMap(({ name, isApp }) => (isApp ? [name] : [])));
  const work = pages.filter(({ needs }) => needs.length > 0);
  if (work.length) print("\nPages, those with the first needs on top");
  for (const page of work) print(`  ${page.path}  ${page.needs.map((need) => describe(page, need, apps)).join("; ")}`);
  const groups = (title: string, lines: string[]): void => {
    if (lines.length) print(`\n${title}\n${lines.map((line) => `  ${line}`).join("\n")}`);
  };
  groups("Pictures to look at: some may be diagrams", pages.flatMap(({ path, pictures }) => pictures.map((picture) => `${path}  ${picture.path}${picture.alt && `  ${picture.alt}`}`)));
  groups("Titles that are the same or nearly", similarTitles.map((paths) => paths.join("  =  ")));
  groups("Pages that say the same", sameText.map((paths) => paths.join("  =  ")));
  groups("Only one page inside", singles.map(({ folder: place, isPage, only }) => `${place}${isPage ? ".md" : "/"}  holds only ${only}`));
  groups("Empty folders in Confluence", emptyFolders);
  groups("Listed on the pages besides you", (authors?.people ?? []).map(({ name, isApp, pages: amount }) => `${name}${isApp ? " (app)" : ""}  ${count(amount, "page", "pages")}`));
  groups("Could not ask who is listed", (authors?.unread ?? []).map(({ path, reason }) => `${path}  ${reason}`));
  if (authors?.people.length) print("\nOnly a new page takes a name off. See what that means for one page with: galley replace <file.md>");
  else if (authors?.asked === 0) print("\nNone of these docs has a page in Confluence, so there was nobody to ask about.");
  else if (authors && authors.unread.length < authors.asked) print(`\n${authors.unread.length ? "Nobody else is listed on the other pages." : "Nobody else is listed on these pages."}`);
  print(`\nLong is over ${limits.longWords} words, deep is more than ${limits.deepLevels} levels down, old is over ${limits.oldDays} days.`);
}

function describe(page: SurveyPage, need: (typeof NEEDS)[number], apps: ReadonlySet<string>): string {
  if (isTool(need) && need !== "draw.io") return `${need} ${page.oldDiagrams[need]}`;
  switch (need) {
    case "draw.io":
      return `draw.io ${page.drawio}${page.drawioFiles < page.drawio ? ` (${count(page.drawioFiles, "file", "files")} here)` : ""}`;
    case "kept-parts":
      return `kept: ${page.kept.join(", ")}`;
    case "deep":
      return `deep: ${page.depth} levels down`;
    case "long":
      return `long: ${page.words} words`;
    case "old":
      return page.changedAt ? `old: changed ${page.changedAt}` : `old: latest date on it is ${page.newestDate}`;
    case "broken-links":
      return `broken links: ${page.brokenLinks.join(", ")}`;
    case "names":
      return `names: ${page.people.join(", ")}`;
    case "authors":
      return `listed: ${(page.authors ?? []).map((name) => (apps.has(name) ? `${name} (app)` : name)).join(", ")}`;
    default:
      return need;
  }
}
