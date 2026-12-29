import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isDrawioName, type SavedDiagram } from "../confluence/drawio.js";
import { PageLinks } from "../confluence/links.js";
import { diagramsIn } from "../core/diagrams.js";
import { linkedFiles } from "../core/linked-files.js";
import { pageFacts } from "../core/page-facts.js";
import { compareDiagrams, type Comparison, sharedBoxes } from "../drawio/compare.js";
import { describePage, oneLine } from "../drawio/describe.js";
import { DrawioError, looksLikeDrawio } from "../drawio/file.js";
import { type Draft, draftOf } from "../drawio/mermaid.js";
import { readDrawio } from "../drawio/read.js";
import type { DrawioPage } from "../drawio/types.js";
import { DocStore, StoreError } from "../server/store.js";
import type { CheckedDiagram } from "../sketch/index.js";
import { locate, locateFile } from "./locate.js";
import { print, printJson } from "./output.js";
import { UsageError } from "./usage.js";

interface DiagramFlags {
  /** A doc or Mermaid file with the redrawn diagram. */
  against: string | undefined;
  /** Only the page with this name. */
  page: string | undefined;
  isJson: boolean;
}
interface Redrawn {
  code: string;
  line: number;
  tree: NonNullable<NonNullable<CheckedDiagram["drawing"]>["tree"]>;
}
interface PageReport extends DrawioPage {
  draft: Draft;
  comparison?: Comparison & { file: string; line: number };
}
interface DiagramReport extends SavedDiagram {
  pages: PageReport[];
}

/** What draw.io files hold, as text or JSON. With `against`, what a redrawn diagram changes. Exits 0 when all is read, or the same; 1 on a difference or a file that cannot be read; 2 when nothing differs, but not everything could be compared. */
export async function diagrams(file: string, { against, page: wanted, isJson }: DiagramFlags): Promise<void> {
  const redrawn = against === undefined ? null : await readRedrawn(against);
  const reports: DiagramReport[] = [];
  const names: string[] = [];
  const { sources, isLeft } = await sourcesOf(file);
  for (const diagram of sources) {
    const { pages, problem } = await readSource(diagram);
    names.push(...pages.map(({ name }) => name));
    const reportOn = (page: DrawioPage): PageReport => {
      const draft = draftOf(page, pages.length > 1 ? `${diagram.name}, ${page.name}` : diagram.name);
      return { ...page, draft, ...(redrawn && draft.code !== null ? { comparison: { file: resolve(process.cwd(), against!), ...closest(page, redrawn) } } : {}) };
    };
    reports.push({ ...diagram, problem, pages: pages.filter(({ name }) => wanted === undefined || name === wanted).map(reportOn) });
  }
  if (wanted !== undefined && !names.includes(wanted)) throw new UsageError(`There is no page "${wanted}". The pages are: ${names.join(", ")}.`);
  const isSame = redrawn ? outcomeOf(reports) : undefined;
  const isOk = redrawn ? isSame === true : reports.every(({ problem, pages }) => !problem && pages.every(({ unread }) => !unread));
  if (!isOk) process.exitCode = isSame === null ? NOT_COMPARED : 1;
  if (isJson) return printJson({ ok: isOk, ...(redrawn ? { isSame } : {}), diagrams: reports });
  const shown = shownAs([file, ...(against === undefined ? [] : [against])]);
  print(reports.map((report) => (redrawn ? describeComparisons(report, shown) : describeReport(report, shown))).join("\n\n"));
  if (isSame !== undefined) print(`\nResult: ${verdict(isSame)}`);
  if (isLeft && !redrawn && reports.some(({ pages }) => pages.length)) print(`\nNext: redraw what is still true in a \`\`\`mermaid block in ${file}, then run: galley diagrams ${file} --against ${file}`);
}

const NOT_COMPARED = 2;

/** True only when every page of every diagram was compared in full. */
function outcomeOf(reports: readonly DiagramReport[]): boolean | null {
  const pages = reports.flatMap((report) => report.pages);
  if (pages.some(({ comparison }) => comparison?.isSame === false)) return false;
  return pages.length > 0 && reports.every(({ problem }) => !problem) && pages.every(({ comparison }) => comparison?.isSame === true) ? true : null;
}

function verdict(isSame: boolean | null): string {
  if (isSame === null) return "NOT FULLY COMPARED. Nothing differs so far, but check what is listed in the picture.";
  return isSame ? "SAME. Every box, group, arrow and word of the original is there. Shapes, colours, links and layers are not compared." : "DIFFERENT";
}

/** Files as the reader typed them, or else from the current folder when they are in it. */
function shownAs(typed: readonly string[]): (file: string) => string {
  const known = new Map(typed.map((file) => [resolve(process.cwd(), file), file]));
  return (file) => {
    const near = relative(process.cwd(), file);
    return known.get(file) ?? (near === ".." || near.startsWith(`..${sep}`) || isAbsolute(near) ? file : near);
  };
}

/** A file itself, or those that belong to a doc: saved by an import, and linked from its text. `isLeft` when the macro is still in it. */
async function sourcesOf(file: string): Promise<{ sources: SavedDiagram[]; isLeft: boolean }> {
  if (extname(file).toLowerCase() !== ".md") return { sources: [{ name: basename(file, extname(file)), file: resolve(process.cwd(), file), preview: null, problem: "" }], isLeft: false };
  const { root, path } = locate(file, process.cwd());
  const store = await DocStore.open(root);
  const { markdown } = await store.read(path);
  const saved = (await new PageLinks(store.root).all())[path]?.diagrams ?? [];
  const linked = linkedFiles(markdown, path)
    .filter((target) => /\.(?:drawio|dio)$/i.test(target))
    .map((target): SavedDiagram => ({ name: basename(target, extname(target)), file: join(store.root, target), preview: null, problem: "" }));
  const known = new Set(saved.map((diagram) => diagram.file));
  const all = [...saved, ...linked.filter((diagram) => !known.has(diagram.file))];
  if (!all.length) throw new UsageError(`${file} has no draw.io diagram that Galley knows of. Import or sync its page to get them, or name the .drawio file.`);
  return { sources: all, isLeft: pageFacts(path, markdown).kept.some(isDrawioName) };
}

async function readSource({ file, problem }: SavedDiagram): Promise<{ pages: DrawioPage[]; problem: string }> {
  if (file === null) return { pages: [], problem };
  const { root, path } = locateFile(file, process.cwd());
  try {
    const bytes = await (await DocStore.open(root)).readFile(path);
    if (!looksLikeDrawio(bytes)) return { pages: [], problem: "It is not a draw.io file." };
    const pages = readDrawio(bytes);
    return { pages, problem: "" };
  } catch (error: unknown) {
    if (error instanceof DrawioError || error instanceof StoreError) return { pages: [], problem: error.message };
    throw error;
  }
}

async function readRedrawn(file: string): Promise<Redrawn[]> {
  const isDoc = extname(file).toLowerCase() === ".md";
  const { root, path } = isDoc ? locate(file, process.cwd()) : locateFile(file, process.cwd());
  const store = await DocStore.open(root);
  const text = isDoc ? (await store.read(path)).markdown : (await store.readFile(path)).toString("utf8").replace(/^\uFEFF/, "");
  const sources = isDoc ? diagramsIn(text) : [{ code: text, line: 1 }];
  const { checkDiagram, withOwnIcons } = await import("../sketch/index.js");
  const icons = withOwnIcons(await store.iconFiles(path));
  const redrawn: Redrawn[] = [];
  for (const { code, line } of sources) {
    const { drawing } = await checkDiagram(code, icons);
    if (!drawing) throw new UsageError(`The diagram at ${file}:${line} has a mistake. "galley check" or "galley draw" says which.`);
    if (/^(?:flowchart|swimlane)/.test(drawing.kind) && drawing.tree) redrawn.push({ code, line, tree: drawing.tree });
  }
  if (!redrawn.length) throw new UsageError(`${file} has no flowchart, and Galley can only compare those. Check another kind by hand, against the lists "galley diagrams" prints.`);
  return redrawn;
}

function closest(page: DrawioPage, redrawn: readonly Redrawn[]): Comparison & { line: number } {
  const nearest = redrawn.map((diagram) => ({ ...diagram, shared: sharedBoxes(page, diagram.tree, diagram.code) })).sort((a, b) => b.shared - a.shared);
  const most = nearest[0]!.shared;
  const found = nearest.filter(({ shared }) => shared === most).map(({ tree, code, line }) => ({ ...compareDiagrams(page, tree, code), line }));
  return found.find(({ isSame }) => isSame) ?? found.find(({ isSame }) => isSame === null) ?? found[0]!;
}

type Shown = (file: string) => string;

function heading({ name, file, preview, problem }: DiagramReport, shown: Shown): string {
  return [`draw.io "${name}"${file ? `  ${shown(file)}` : ""}`, ...(preview ? [`Picture of it: ${shown(preview)}`] : []), ...(problem ? [`Not read: ${problem}`] : [])].map(oneLine).join("\n");
}

function describeReport(report: DiagramReport, shown: Shown): string {
  const pages = report.pages.map((page) => {
    const { code, reason, notes } = page.draft;
    if (page.unread) return describePage(page);
    const draft = code === null ? `No Mermaid draft: ${reason}` : ["First Mermaid draft. Check it against the lists above:", ...notes.map((note) => `  ${note}`), "", code].join("\n");
    return `${describePage(page)}\n\n${draft}`;
  });
  return [heading(report, shown), ...pages].join("\n\n");
}

function describeComparisons(report: DiagramReport, shown: Shown): string {
  const pages = report.pages.map(({ name, problems, comparison, draft }) => {
    const list = (title: string, items: string[]): string[] => (items.length ? [`  ${title}`, ...items.map((item) => `    ${item}`)] : []);
    if (!comparison) return [`Page "${name}": NOT COMPARED. ${draft.reason}`, ...list("Not clear in the original", problems.filter((problem) => problem !== draft.reason))].map(oneLine).join("\n");
    const { file, line, isSame, ...found } = comparison;
    return [
      `Page "${name}" and the diagram at ${shown(file)}:${line}: ${isSame === null ? "NOT FULLY COMPARED" : isSame ? "SAME" : "DIFFERENT"}`,
      ...list("Boxes that are missing", found.missingBoxes),
      ...list("Boxes that are new", found.addedBoxes),
      ...list("Arrows that are missing", found.missingArrows),
      ...list("Arrows that are new", found.addedArrows),
      ...list("Arrows with other words", found.rewordedArrows),
      ...list("Arrows with another line or arrowhead", found.changedArrows),
      ...list("Boxes with other words", found.rewordedBoxes),
      ...list("In another group", found.movedBoxes),
      ...list("Shorter, which is fine", found.shortened),
      ...list("Not compared. Check in the picture", found.notCompared),
    ].map(oneLine).join("\n");
  });
  return [heading(report, shown), ...pages].join("\n\n");
}
