import { lstat, readFile, writeFile } from "node:fs/promises";
import { basename, extname, resolve, sep } from "node:path";
import { diagramsIn, type DiagramSource } from "../core/diagrams.js";
import type { Note } from "../core/types.js";
import { ICON_FOLDER } from "../server/store.js";
import type { Finding, OwnIcons } from "../sketch/index.js";
import { locate, locateFile, openDocs, type Location } from "./locate.js";
import { print, printJson } from "./output.js";
import { UsageError } from "./usage.js";

const MADE_BY = 'data-made-by="galley"';

interface Problem extends Finding {
  /** Line in the file, not in the diagram. */
  line: number;
}
interface Drawn {
  line: number;
  kind: string | null;
  /** Null when the diagram has an error. */
  file: string | null;
  width?: number;
  height?: number;
  problems: Problem[];
}

// Mermaid takes a moment to load, so only the commands that draw wait for it.
const loadSketch = () => import("../sketch/index.js");

/** Our icons, and the ones a file in this docs folder can use. */
async function iconsFor(root: string, path = ""): Promise<OwnIcons> {
  const { withOwnIcons } = await loadSketch();
  return withOwnIcons(await (await openDocs(root)).iconFiles(path));
}

const inFile = (findings: Finding[], first: number): Problem[] => findings.map((finding) => ({ ...finding, line: first + finding.line - 1 }));

/** The mistakes and advice for every diagram in a doc, as notes. Only a diagram that cannot be drawn is a warning. */
export async function diagramNotes(markdown: string, { root, path }: Location): Promise<Note[]> {
  const sources = diagramsIn(markdown);
  if (!sources.length) return [];
  const { checkDiagram } = await loadSketch();
  const icons = await iconsFor(root, path);
  const notes: Note[] = [];
  for (const { code, line } of sources) {
    for (const problem of inFile((await checkDiagram(code, icons)).findings, line)) {
      const where = problem.source ? ` at "${problem.source}"` : "";
      notes.push({ level: problem.level === "error" ? "warning" : "info", line: problem.line, message: `Diagram${where}: ${problem.message} ${problem.fix}` });
    }
  }
  return notes;
}

/** What to change in an icon file. None when it is ready to use. */
export async function iconNotes(file: string): Promise<Note[]> {
  const { root, path } = locateFile(file, process.cwd());
  const source = await (await openDocs(root)).readIcon(path);
  const name = basename(path).slice(0, -".svg".length);
  const { checkIcon } = await loadSketch();
  const problems = checkIcon({ name, source });
  const isInPlace = resolve(file).split(sep).slice(-3, -1).join("/") === ICON_FOLDER;
  if (!isInPlace) problems.push(`Move it to ${ICON_FOLDER}/${basename(path)} in the docs folder. Galley only finds icons there, or in the same place beside a doc.`);
  return problems.map((message) => ({ level: "warning", line: 1, message }));
}

export async function printExamples(kind: string | undefined): Promise<void> {
  const { examples } = await loadSketch();
  if (kind === undefined) {
    const width = Math.max(...examples.map((example) => example.kind.length));
    for (const example of examples) print(`${example.kind.padEnd(width)}  ${example.use}`);
    return print("\nPrint one with: galley draw --example flow");
  }
  const example = examples.find((candidate) => candidate.kind === kind);
  if (!example) throw new UsageError(`There is no example "${kind}". Use one of: ${examples.map((candidate) => candidate.kind).join(", ")}.`);
  print(example.code);
}

export async function printIcons(isJson: boolean): Promise<void> {
  const { iconGroups, iconItems, SCREEN_ITEMS } = await loadSketch();
  const screens = SCREEN_ITEMS.map((item) => ({ ...item, group: "Screens", also: [] as string[] }));
  const items = [...screens, ...iconItems((await iconsFor(process.cwd())).icons)];
  if (isJson) return printJson({ icons: items });
  const width = Math.max(...items.map(({ name }) => name.length));
  for (const [index, { title, items: inGroup }] of iconGroups(items).entries()) {
    print(index ? `\n${title}` : title);
    for (const { name, use, also } of inGroup) print(`${name.padEnd(width)}  ${use}${also.length ? ` (${also.join(", ")})` : ""}`);
  }
  print("\nPut one in front of a label: A[sketch:lock Sign in]");
}

async function sourcesOf(file: string): Promise<Location & { sources: DiagramSource[] }> {
  const isDoc = extname(file).toLowerCase() === ".md";
  if (!isDoc && ![".mmd", ".mermaid"].includes(extname(file).toLowerCase())) throw new UsageError(`"galley draw" reads Markdown docs (.md) and Mermaid files (.mmd), not "${basename(file)}".`);
  if (isDoc) {
    const { root, path } = locate(file, process.cwd());
    const sources = diagramsIn((await (await openDocs(root)).read(path)).markdown);
    if (!sources.length) throw new UsageError(`${file} has no diagram. Add one in a \`\`\`mermaid block. "galley draw --example" shows how.`);
    return { root, path, sources };
  }
  const { root, path } = locateFile(file, process.cwd());
  const code = (await (await openDocs(root)).readFile(path)).toString("utf8").replace(/^\uFEFF/, "");
  return { root, path, sources: [{ code, line: 1 }] };
}

function outputFor(file: string, out: string | undefined, index: number, amount: number): string {
  const target = out ?? `${file.slice(0, -extname(file).length)}.svg`;
  if (extname(target).toLowerCase() !== ".svg") throw new UsageError(`--out must end in .svg. For a PNG, open the doc in Galley and copy the diagram from there.`);
  return amount === 1 ? target : `${target.slice(0, -4)}-${index + 1}.svg`;
}

/** Replaces a drawing Galley made before, and nothing else. */
async function assertOurs(file: string): Promise<void> {
  const info = await lstat(file).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  });
  if (!info) return;
  const isOurs = info.isFile() && (await readFile(file, "utf8")).slice(0, 200).includes(MADE_BY);
  if (!isOurs) throw new UsageError(`${file} already exists and Galley did not draw it. Choose another name with --out.`);
}

export async function draw(file: string, out: string | undefined, isJson: boolean): Promise<void> {
  const { root, path, sources } = await sourcesOf(file);
  const targets = sources.map((_, index) => outputFor(file, out, index, sources.length));
  for (const target of targets) await assertOurs(target);
  const { checkDiagram, svgFile } = await loadSketch();
  const icons = await iconsFor(root, path);
  const diagrams: Drawn[] = [];
  for (const [index, { code, line }] of sources.entries()) {
    const { drawing, findings } = await checkDiagram(code, icons);
    const problems = inFile(findings, line);
    const target = targets[index]!;
    if (drawing) await writeFile(target, svgFile(drawing));
    diagrams.push({ line, kind: drawing?.kind ?? null, file: drawing ? resolve(target) : null, ...(drawing ? { width: Math.round(drawing.width), height: Math.round(drawing.height) } : {}), problems });
  }
  const isOk = diagrams.every(({ problems }) => problems.every(({ level }) => level !== "error"));
  if (!isOk) process.exitCode = 1;
  if (isJson) return printJson({ ok: isOk, diagrams });
  for (const { file: made, problems } of diagrams) {
    for (const { line, level, source, message, fix } of problems) print(`${file}:${line} ${level}: ${message}\n    ${source}\n    ${fix}`);
    if (made) print(`Drew ${made}`);
  }
}
