import {
  detectFlowchart,
  parseFlowchart,
  type FlowChainStmt,
  type FlowDocument,
  type FlowEdge,
  type FlowModel,
  type FlowNodeStmt,
  type FlowStatementNode,
  type FlowSubgraph,
} from "@mermaid-js/diagram-flowchart/language";
import { outlineOf } from "./names";

export interface Mention {
  node: FlowNodeStmt;
  chain: FlowChainStmt;
  /** The group this line is written in. */
  group: string | null;
}
export interface Arrow {
  edge: FlowEdge;
  chain: FlowChainStmt;
}
/** A flowchart's text with what Mermaid reads in it. Every node of the tree knows its place in the text. */
export interface Flow {
  text: string;
  model: FlowModel;
  tree: FlowDocument;
  mentions: Mention[];
  arrows: Arrow[];
  groups: FlowSubgraph[];
  /** Every statement but groups, in the order written. */
  statements: FlowStatementNode[];
}
export interface Unreadable {
  line: number;
}

export function isFlowchart(text: string) {
  return detectFlowchart(text) !== undefined;
}

export function readFlow(text: string): Flow | Unreadable {
  const { model, ast, diagnostics } = parseFlowchart(text);
  const problem = diagnostics.find(({ severity }) => severity === "error");
  if (problem || !model || !ast) return { line: text.slice(0, problem?.range.start ?? 0).split("\n").length };
  const flow: Flow = { text, model, tree: ast, mentions: [], arrows: [], groups: [], statements: [] };
  collect(ast.children, null, flow);
  return flow;
}

export const isFlow = (flow: Flow | Unreadable): flow is Flow => "model" in flow;

function collect(statements: FlowStatementNode[], group: string | null, flow: Flow) {
  for (const statement of statements) {
    if (statement.type === "Subgraph") {
      flow.groups.push(statement);
      collect(statement.children, statement.name, flow);
      continue;
    }
    flow.statements.push(statement);
    if (statement.type !== "Chain") continue;
    for (const child of statement.children) {
      if (child.type === "Node") flow.mentions.push({ node: child, chain: statement, group });
      else flow.arrows.push({ edge: child, chain: statement });
    }
  }
}

export function isEmptyFlow(flow: Flow) {
  return !flow.model.vertices.length && !flow.model.subgraphs.length;
}

/** The boxes: Mermaid also keeps a vertex for each group that an arrow points to. */
export function boxesOf({ model }: Flow) {
  const groups = new Set(model.subgraphs.map(({ id }) => id));
  return model.vertices.filter(({ id }) => !groups.has(id));
}

export const groupOf = ({ model }: Flow, box: string) => model.subgraphs.find(({ nodes }) => nodes.includes(box))?.id ?? null;

type Plain = Record<string, unknown>;
/** What a diagram says, without how it is written. Two texts with equal facts draw the same boxes, arrows and words. */
export interface Facts {
  boxes: Record<string, Plain & { text: string; outline: string; classes: string[] }>;
  arrows: (Plain & { start: string; end: string; text: string; stroke: string })[];
  groups: Record<string, Plain & { title: string; nodes: string[] }>;
  rest: Plain & { direction: string; accTitle: string };
  /** Lines that Mermaid skips. */
  comments: string[];
}

const isMarkdown = (labelType: string) => labelType === "markdown";

export function factsOf(flow: Flow): Facts {
  const { vertices: _vertices, edges, subgraphs, warnings: _warnings, ...rest } = flow.model;
  const boxes: Facts["boxes"] = Object.create(null);
  for (const { id, ast: _ast, type, labelType, classes, metadata, ...vertex } of boxesOf(flow)) {
    const { label: _label, shape: _shape, icon: _icon, ...more } = metadata ?? {};
    boxes[id] = { ...vertex, isMarkdown: isMarkdown(labelType), outline: outlineOf(type), classes: [...new Set(classes)], more };
  }
  const groups: Facts["groups"] = Object.create(null);
  for (const { ast: _ast, listed: _listed, labelType, nodes, ...group } of subgraphs) {
    groups[group.id] = { ...group, isMarkdown: isMarkdown(labelType), nodes: [...nodes] };
  }
  const arrows = edges.map(({ id, ast: _ast, labelType, ...edge }) => ({
    ...edge,
    isMarkdown: isMarkdown(labelType),
    name: edge.isUserDefinedId ? id : "",
  }));
  return structuredClone({ boxes, arrows, groups, rest: { ...rest }, comments: flow.text.match(/^[ \t]*%%[^\r\n]*/gm) ?? [] }) as Facts;
}

const byText = (a: unknown, b: unknown) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);

/** Equal facts give equal text, whatever the order they were written in. */
export function canonical({ boxes, arrows, groups, rest, comments }: Facts) {
  // Where something is written may change. What it says may not.
  const sortKeys = (key: string, value: unknown) =>
    key === "range" ? undefined : value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value;
  const stable = <T,>(value: T): T => JSON.parse(JSON.stringify(value, sortKeys)) as T;
  const each = <T extends object>(items: Record<string, T>, change: (item: T) => T) =>
    Object.fromEntries(Object.entries(items).map(([id, item]) => [id, change(item)]));
  return JSON.stringify(
    stable({
      boxes: each(boxes, (box) => ({ ...box, classes: [...box.classes].sort() })),
      groups: each(groups, (group) => ({ ...group, nodes: [...group.nodes].sort() })),
      arrows: arrows.map(stable).sort(byText),
      rest,
      comments,
    }),
  );
}
