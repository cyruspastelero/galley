import { lstat, mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { guide } from "../core/guide.js";

const SKILLS = fileURLToPath(new URL("../../skills", import.meta.url));
/** Claude Code reads the first, Codex and other agents the second. */
const SKILL_FOLDERS = [".claude/skills", ".agents/skills"];
const MARK = "<!-- galley -->";
const POINTER = `${MARK}
## Docs in this folder

This folder is open in Galley. Run \`galley guide\` before you write, move or publish a doc here.
`;

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

/** False when the file is already there. */
async function createFile(file: string, text: string): Promise<boolean> {
  try {
    await writeFile(file, text, { flag: "wx" });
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
  if (current.includes("galley guide") || current.includes(MARK)) return [`${resolve(file)} already mentions Galley.`];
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

/** Copies the skills into the folder. A skill that differs was changed by the reader or is older, so it stays. */
export async function installSkills(folder: string, { followLinks }: { followLinks: boolean }): Promise<string[]> {
  const names = (await readdir(SKILLS)).filter((name) => name.startsWith("galley-")).sort();
  const lines: string[] = [];
  for (const target of SKILL_FOLDERS) {
    const isSafe = followLinks || (await Promise.all(names.map((name) => staysInside(folder, join(folder, target, name))))).every(Boolean);
    if (!isSafe) {
      lines.push(`${resolve(folder, target)} leads outside this folder, so no skills were added there.`);
      continue;
    }
    for (const name of names) {
      const text = await readFile(join(SKILLS, name, "SKILL.md"), "utf8");
      const file = join(folder, target, name, "SKILL.md");
      await mkdir(join(folder, target, name), { recursive: true });
      if (await createFile(file, text)) continue;
      if ((await readFile(file, "utf8")) !== text) lines.push(`${resolve(file)} is different, so it was left alone. Delete it to get the current ${name}.`);
    }
    lines.push(`Skills are in ${resolve(folder, target)}: ${names.join(", ")}`);
  }
  return lines;
}
