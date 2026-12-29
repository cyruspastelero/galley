import { drawDiagram, type Drawing, type SyntaxNode } from "./engine.js";
import { builtInIcons, closestNames, type IconSet } from "./icons.js";
import { SCREENS, isScreen } from "./labels.js";

/** Something wrong with a diagram, or that makes it hard to read. */
export interface Finding {
  level: "error" | "warning";
  /** 1-based, in the diagram's own text. */
  line: number;
  /** That line, as written. */
  source: string;
  message: string;
  /** What to do about it. */
  fix: string;
}
export interface CheckedDiagram {
  /** Null when the diagram has an error. */
  drawing: Drawing | null;
  findings: Finding[];
}

export const KINDS = ["flowchart", "swimlane", "sequenceDiagram", "stateDiagram-v2", "erDiagram", "classDiagram", "mindmap"];
const MOST_BOXES = 12;
const MOST_WORDS = 5;
/** Wider than this, the lettering gets too small once the drawing is fitted to a page. */
const WIDEST = 1300;
const BOX_TYPES = new Set(["Node", "State", "Entity", "Class", "ClassRef", "Participant", "ParticipantRef"]);
const LINK = /\s*(?:<?-->|<?---?>?|-\.->?|==+>?|~~~|\|)/;
const PAIRS: Record<string, string> = { "[": "]", "(": ")", "{": "}", "|": "|" };

interface SyntaxProblem {
  code: string;
  line: number;
  column: number;
  shortMessage: string;
}

const isSyntaxProblem = (error: unknown): error is Error & SyntaxProblem => error instanceof Error && "shortMessage" in error && "code" in error;

/** Draws a diagram and says what is wrong with it, in words that say how to fix it. */
export async function checkDiagram(code: string, icons: IconSet = builtInIcons): Promise<CheckedDiagram> {
  const lines = code.split(/\r?\n/);
  const at = (line: number): string => (lines[line - 1] ?? "").trim();
  try {
    const drawing = await drawDiagram(code, { icons });
    const findings = drawing.isSketch ? advice(code, lines, drawing, icons) : [];
    return { drawing, findings: findings.map((finding) => ({ ...finding, source: at(finding.line) })) };
  } catch (error: unknown) {
    if (!isSyntaxProblem(error)) throw error;
    const line = error.line ?? 1;
    return { drawing: null, findings: [{ level: "error", line, source: at(line), ...(await explain(error, lines, line)) }] };
  }
}

type Advice = Omit<Finding, "source">;
type Explanation = Pick<Finding, "message" | "fix">;

async function explain(problem: SyntaxProblem, lines: string[], line: number): Promise<Explanation> {
  const source = lines[line - 1] ?? "";
  if (problem.code === "UNSUPPORTED_DIAGRAM") return missingKind(lines);
  const [message = "", ...hints] = problem.shortMessage.split("; ");
  const isFlow = /^\s*(?:flowchart|graph|swimlane)\b/m.test(lines.join("\n"));
  const rewritten = isFlow ? (quoteLabel(source, problem.column) ?? replaceArrow(source, problem.column) ?? renameEnd(source, problem.column)) : null;
  // Only offer a line that Mermaid can read.
  if (rewritten && (await isReadable(`flowchart LR\n${rewritten.line}`))) return { message: rewritten.message, fix: `Write: ${rewritten.line.trim()}` };
  return { message: sentence(message), fix: hints.length ? sentence(hints.join("; ")) : "Correct this line. `galley draw --example` prints diagrams to start from." };
}

const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1).replace(/\.$/, "")}.`;
const isReadable = (code: string): Promise<boolean> => drawDiagram(code).then(() => true, () => false);

function missingKind(lines: string[]): Explanation {
  const text = lines.join("\n");
  const guess = /->>/.test(text) ? "sequenceDiagram" : /\|\|--|\}o--|--o\{/.test(text) ? "erDiagram" : /\[\*\]/.test(text) ? "stateDiagram-v2" : "flowchart LR";
  const hasFence = /^\s*```/.test(lines[0] ?? "");
  return {
    message: "The first line does not say what kind of diagram this is.",
    fix: hasFence ? "Remove the ``` lines from this file. They belong only inside a Markdown doc." : `Start with one of ${KINDS.join(", ")}. Here that is probably: ${guess}`,
  };
}

interface Rewrite {
  line: string;
  message: string;
}

/** Brackets and quotes inside a label end it early unless the whole label is in quotes. */
function quoteLabel(line: string, column: number): Rewrite | null {
  const opened = [...line.slice(0, column).matchAll(/(?<=[\w)\]}])\s*([[({])|(\|)/g)].map((match) => ({ index: match.index + match[0].length - 1, open: match[1] ?? match[2]! }));
  const bars = opened.filter(({ open }) => open === "|");
  const start = bars.length % 2 ? bars[0] : opened.filter(({ open }) => open !== "|").find(({ index }) => !closes(line, index, column));
  if (!start) return null;
  const rest = line.slice(start.index + 1);
  const close = PAIRS[start.open]!;
  const link = start.open === "|" ? -1 : rest.search(LINK);
  const end = start.open === "|" ? rest.indexOf(close) : rest.lastIndexOf(close, link < 0 ? undefined : link);
  if (end < 0) return null;
  const label = rest.slice(0, end);
  if (!/["[\](){}]/.test(label)) return null;
  const inside = label.trim().replace(/^"([^"]*)"$/, "$1").replaceAll('"', "#quot;");
  return { line: `${line.slice(0, start.index + 1)}"${inside}"${rest.slice(end)}`, message: "This label holds brackets or quotes, so it must be in double quotes." };
}

/** Whether the bracket at `index` is closed again before `column`. */
function closes(line: string, index: number, column: number): boolean {
  return line.slice(index + 1, column - 1).includes(PAIRS[line[index]!]!);
}

function replaceArrow(line: string, column: number): Rewrite | null {
  const arrow = /^\s*(<?(?:-{1,2}|=|–|—|→|⟶|⇒)>?>?)(?=[\s|\w[({]|$)/u.exec(line.slice(Math.max(0, column - 1)));
  if (!arrow || arrow[1] === "-->") return null;
  const from = column - 1 + arrow[0].length - arrow[1]!.length;
  return { line: `${line.slice(0, from)}-->${line.slice(from + arrow[1]!.length)}`, message: `"${arrow[1]}" is not an arrow in a flowchart.` };
}

function renameEnd(line: string, column: number): Rewrite | null {
  if (!/^end\b/.test(line.slice(column - 1))) return null;
  const rest = line.slice(column + 2);
  return { line: `${line.slice(0, column - 1)}finish${/^\s*[[({]/.test(rest) ? "" : "[End]"}${rest}`, message: 'A box cannot be called "end", because that word closes a group.' };
}

function nodesOf(tree: SyntaxNode | null): SyntaxNode[] {
  return tree ? [tree, ...(tree.children ?? []).flatMap(nodesOf)] : [];
}

const labelOf = (node: SyntaxNode): string => {
  const { label, description, alias } = node as { label?: string | { text?: string }; description?: string; alias?: { text?: string } };
  return (typeof label === "string" ? label : label?.text) ?? description ?? alias?.text ?? "";
};

function advice(code: string, lines: string[], drawing: Drawing, icons: IconSet): Advice[] {
  const nodes = nodesOf(drawing.tree);
  const lineOf = (node: SyntaxNode): number => code.slice(0, node.range?.start ?? 0).split("\n").length;
  const boxes = new Map(nodes.filter(({ type }) => BOX_TYPES.has(type)).map((node) => [String(node["name"]), node]));
  const warn = (line: number, message: string, fix: string): Advice => ({ level: "warning", line, message, fix });
  const found: Advice[] = [...unknownIcons(lines, icons), ...unknownClasses(lines), ...splitNames(lines, drawing.kind)];
  if (boxes.size > MOST_BOXES) found.push(warn(1, `It has ${boxes.size} boxes. More than ${MOST_BOXES} is hard to read.`, "Split it into two diagrams, or merge steps that always happen together."));
  for (const node of nodes) {
    const label = labelOf(node).replace(/sketch:[\w-]+/g, "").replace(/<[^>]*>/g, " ").trim();
    if (label.includes("\\n")) found.push(warn(lineOf(node), "\\n is drawn as written.", "Use <br/> for a new line, or leave it out: long labels wrap by themselves."));
    const words = label.split(/\s+/).filter(Boolean).length;
    if (words > MOST_WORDS && node.type !== "Note") found.push(warn(lineOf(node), `"${label}" has ${words} words.`, `Keep a label to ${MOST_WORDS} words. Put the rest in the text around the diagram.`));
  }
  const direction = nodes.find(({ type }) => type === "Header")?.["direction"];
  if (drawing.kind.startsWith("flowchart") && (direction === "LR" || direction === "RL") && !/^\s*swimlane/m.test(code) && drawing.width > WIDEST) {
    found.push(warn(1, "This left-to-right diagram is so wide that its text gets small on a page.", "Change LR to TD on the first line, or use fewer steps in a row."));
  }
  found.push(...unlabelledExits(nodes, lineOf));
  const marked = code.match(/:::key\b|^\s*class\s+\S.*\skey\s*;?\s*$/gm)?.length ?? 0;
  if (marked > 2) found.push(warn(1, `${marked} things are highlighted, so none stands out.`, "Keep :::key on the one step that matters most."));
  return found.sort((a, b) => a.line - b.line);
}

/** Mermaid reads `In review --> Done` as two states, "In" and "review", and says nothing. */
function splitNames(lines: string[], kind: string): Advice[] {
  if (!kind.startsWith("state")) return [];
  return lines.flatMap((text, index): Advice[] => {
    const name = /^\s*(?!state\b|note\b|class\b)([\w-]+(?:[ \t]+[\w-]+)+)\s*-->/.exec(text)?.[1] ?? /-->\s*([\w-]+(?:[ \t]+[\w-]+)+)\s*(?::|$)/.exec(text)?.[1];
    if (!name) return [];
    const id = name.replace(/[ \t-]+(\w)/g, (_, letter: string) => letter.toUpperCase());
    return [{ level: "error", line: index + 1, message: `A state's name cannot hold a space, so "${name}" was read as more than one state.`, fix: `Add the line: state "${name}" as ${id}. Then write ${id} in the arrows.` }];
  });
}

function unlabelledExits(nodes: SyntaxNode[], lineOf: (node: SyntaxNode) => number): Advice[] {
  const decisions = new Set(nodes.filter(({ type, shape }) => type === "Node" && shape === "diamond").map(({ name }) => name));
  const exits = nodes.filter(({ type, from }) => type === "Edge" && decisions.has(from));
  return [...decisions].flatMap((name): Advice[] => {
    const own = exits.filter(({ from }) => from === name);
    const bare = own.find((exit) => !labelOf(exit).trim());
    if (own.length < 2 || !bare) return [];
    return [{ level: "warning", line: lineOf(bare), message: `Not every way out of the decision "${String(name)}" says when it is taken.`, fix: `Label each one: ${String(name)} -->|Yes| ${String(bare["to"])}` }];
  });
}

function unknownIcons(lines: string[], icons: IconSet): Advice[] {
  const names = { ...Object.fromEntries(Object.entries(icons).map(([name, { also }]) => [name, also])), ...Object.fromEntries(Object.keys(SCREENS).map((name) => [name, []])) };
  return lines.flatMap((text, index) =>
    [...text.matchAll(/\bsketch:([\w-]*)|\bfa[bdklrs]?:(?:fa-)?([\w-]+)|\bicon:\s*"(?!sketch:)([^"]+)"/g)].flatMap(([written, sketch, awesome, bare]): Advice[] => {
      const name = sketch ?? awesome ?? bare ?? "";
      if ((sketch !== undefined || bare !== undefined) && (Object.hasOwn(icons, name) || (sketch !== undefined && isScreen(name)))) return [];
      const close = closestNames(name.replace(/^.*:/, ""), names);
      const fix = close.length ? `Closest: ${close.map((found) => `sketch:${found}`).join(", ")}.` : "`galley draw --icons` lists every name.";
      return [{ level: "warning", line: index + 1, message: `There is no icon called "${written.replace(/^icon:\s*/, "").replaceAll('"', "")}".`, fix }];
    }),
  );
}

function unknownClasses(lines: string[]): Advice[] {
  const known = new Set(["key", ...lines.flatMap((line) => (/^\s*classDef\s+([\w,-]+)/.exec(line)?.[1] ?? "").split(","))]);
  return lines.flatMap((text, index) =>
    [...text.matchAll(/:::([\w-]+)/g)].flatMap(([, name = ""]): Advice[] =>
      known.has(name) ? [] : [{ level: "warning", line: index + 1, message: `:::${name} does nothing, because no classDef defines it.`, fix: "Use :::key to highlight a step, or remove it." }],
    ),
  );
}
