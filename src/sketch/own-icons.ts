import { ICON_NAME, IconError, iconProblems, inkIcon } from "./icon-file.js";
import { builtInIcons, isBuiltIn, type IconSet } from "./icons.js";
import { isScreen } from "./labels.js";

export interface IconFile {
  /** The file's name without `.svg`. */
  name: string;
  source: string;
}
export interface OwnIcons {
  /** The built-in icons and the reader's. */
  icons: IconSet;
  /** Why a file cannot be used, by its name. */
  refused: Record<string, string>;
}

const nameProblem = (name: string): string | null => {
  if (isBuiltIn(name) || isScreen(name)) return `"${name}" is the name of a built-in icon. Rename the file.`;
  return ICON_NAME.test(name) ? null : `"${name}" is not an icon name. Use small letters, digits and dashes, such as price-tag.svg.`;
};

/** Why a file was refused. Nothing one file holds may stop the others, so an error nobody foresaw refuses it too. */
const reasonFor = (error: unknown): string => (error instanceof IconError ? error.message : "It cannot be drawn. Use fewer and simpler shapes.");

/** Adds a reader's own icons to ours. Their files are read as hostile, and drawn again in our pen. */
export function withOwnIcons(files: IconFile[]): OwnIcons {
  const own: OwnIcons = { icons: { ...builtInIcons }, refused: Object.create(null) as Record<string, string> };
  for (const { name, source } of files) {
    const problem = nameProblem(name);
    if (problem) {
      own.refused[name] = problem;
      continue;
    }
    try {
      own.icons[name] = { body: inkIcon(source), use: "Your own icon", group: "Your icons", also: [] };
    } catch (error: unknown) {
      own.refused[name] = reasonFor(error);
    }
  }
  return own;
}

/** What to change so that an icon fits beside the built-in ones. */
export function checkIcon({ name, source }: IconFile): string[] {
  const problem = nameProblem(name);
  try {
    return [...(problem ? [problem] : []), ...iconProblems(source)];
  } catch (error: unknown) {
    return [...(problem ? [problem] : []), reasonFor(error)];
  }
}
