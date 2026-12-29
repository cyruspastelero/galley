import { lstat, mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { guide, pageTitles } from "../core/guide.js";

const SKILLS = fileURLToPath(new URL("../../skills", import.meta.url));
/** Claude Code reads the first, Codex and other agents the second. */
const SKILL_FOLDERS = [".claude/skills", ".agents/skills"];
const MARK = "<!-- galley -->";
const POINTER = `${MARK}
## Docs in this folder

This folder is open in Galley. Run \`galley guide\` before you write, move or publish a doc here.
Use \`galley where "Title" --json\` to find the doc or choose where to write it.
Follow **Live edits** in \`galley guide\` to report your name, document and current line while editing.
When the reader asks for a local link, run \`galley link <file-or-folder> --json\` and give them its \`url\`.

### Page titles

${pageTitles}
`;

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

/** False when the file is already there. */
async function createFile(file: string, content: string | Uint8Array): Promise<boolean> {
  try {
    await writeFile(file, content, { flag: "wx" });
    return true;
  } catch (error: unknown) {
    if (hasCode(error, "EEXIST")) return false;
    throw error;
  }
}

/** Writes AGENTS.md, or adds a pointer to the end of the one that is there. Returns what to tell the reader. */
export async function writeInstructions(folder: string): Promise<string[]> {
  const file = join(folder, "AGENTS.md");
  if (await createFile(file, guide)) {
    // Claude Code reads CLAUDE.md, most other agents read AGENTS.md. One points to the other.
    await createFile(join(folder, "CLAUDE.md"), "@AGENTS.md\n");
    return [`Created ${resolve(file)}`];
  }
  // A link leads to instructions shared with other folders, which are not Galley's to change.
  if ((await lstat(file)).isSymbolicLink()) {
    return [`${resolve(file)} is a link, so it was left alone. Add this line to it yourself: Run "galley guide" before you write docs here.`];
  }
  const current = await readFile(file, "utf8");
  if (current === guide || current.includes("galley guide") || current.includes(MARK)) return [`${resolve(file)} already mentions Galley.`];
  await writeFile(file, `\n\n${POINTER}`, { flag: "a" });
  return [`Added a section about Galley to the end of ${resolve(file)}`];
}

/** False when a link on the way leads out of the folder. A folder somebody sent you could hold one. */
async function staysInside(folder: string, target: string): Promise<boolean> {
  let existing = target;
  while (!(await lstat(existing).then(() => true, () => false))) existing = dirname(existing);
  const real = await realpath(existing).catch(() => null);
  if (real === null) return false;
  const path = relative(await realpath(folder), real);
  return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

/** The files of a skill, as paths inside its folder. */
async function filesOf(skill: string, inside = ""): Promise<string[]> {
  const entries = await readdir(join(skill, inside), { withFileTypes: true });
  const found = await Promise.all(
    entries.map((entry) => {
      const path = join(inside, entry.name);
      if (entry.name.startsWith(".")) return [];
      return entry.isDirectory() ? filesOf(skill, path) : entry.isFile() ? [path] : [];
    }),
  );
  return found.flat().sort();
}

/** Copies the skills into the folder. A file that differs was changed by the reader or is older, so it stays. */
export async function installSkills(folder: string, { followLinks, from = SKILLS }: { followLinks: boolean; from?: string }): Promise<string[]> {
  const names = (await readdir(from)).filter((name) => name.startsWith("galley-")).sort();
  const files = (await Promise.all(names.map(async (name) => (await filesOf(join(from, name))).map((path) => join(name, path))))).flat();
  const lines: string[] = [];
  for (const target of SKILL_FOLDERS) {
    const isSafe = followLinks || (await Promise.all(files.map((file) => staysInside(folder, join(folder, target, file))))).every(Boolean);
    if (!isSafe) {
      lines.push(`${resolve(folder, target)} leads outside this folder, so no skills were added there.`);
      continue;
    }
    for (const path of files) {
      const content = await readFile(join(from, path));
      const file = join(folder, target, path);
      await mkdir(dirname(file), { recursive: true });
      if (await createFile(file, content)) continue;
      if (!(await readFile(file)).equals(content)) lines.push(`${resolve(file)} is different, so it was left alone. Delete it to get the current one.`);
    }
    lines.push(`Skills are in ${resolve(folder, target)}: ${names.join(", ")}`);
  }
  return lines;
}
