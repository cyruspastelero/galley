import { NEEDS, survey, type Survey, type SurveyPage } from "../confluence/survey.js";
import { count } from "./locate.js";
import { print, printJson } from "./output.js";

/** What needs work in a folder of docs. Changes nothing and asks Confluence nothing. */
export async function surveyCommand(folder: string, isJson: boolean): Promise<void> {
  const found = await survey(folder);
  if (isJson) return printJson(found);
  report(found);
}

function report({ folder, limits, counts, pages, similarTitles, sameText, singles, emptyFolders }: Survey): void {
  print(`${count(pages.length, "page", "pages")} in ${folder}`);
  for (const need of NEEDS) if (counts[need]) print(`  ${need.padEnd(13)} ${counts[need]}`);
  const work = pages.filter(({ needs }) => needs.length > 0);
  if (work.length) print("\nPages, those with the first needs on top");
  for (const page of work) print(`  ${page.path}  ${page.needs.map((need) => describe(page, need)).join("; ")}`);
  const groups = (title: string, lines: string[]): void => {
    if (lines.length) print(`\n${title}\n${lines.map((line) => `  ${line}`).join("\n")}`);
  };
  groups("Titles that are the same or nearly", similarTitles.map((paths) => paths.join("  =  ")));
  groups("Pages that say the same", sameText.map((paths) => paths.join("  =  ")));
  groups("Only one page inside", singles.map(({ folder: place, isPage, only }) => `${place}${isPage ? ".md" : "/"}  holds only ${only}`));
  groups("Empty folders in Confluence", emptyFolders);
  print(`\nLong is over ${limits.longWords} words, deep is more than ${limits.deepLevels} levels down, old is over ${limits.oldDays} days.`);
}

function describe(page: SurveyPage, need: (typeof NEEDS)[number]): string {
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
    default:
      return need;
  }
}
