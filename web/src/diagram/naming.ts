import { boxesOf, type Flow } from "./read";
import type { Selection } from "./edit";
import { decode, splitLabel } from "./words";

const oneLine = (label: string) => {
  const { icon, words } = splitLabel(label);
  return ((decode(words) ?? words.replace(/<[^>]*>/g, "")) || icon.replace(/^.*:/, "")).replace(/\s+/g, " ").trim();
};

/** What a person calls a box or group. Mermaid's own names are never shown. */
export function nameOf(flow: Flow, id: string) {
  const group = flow.model.subgraphs.find((one) => one.id === id);
  const label = group?.title ?? boxesOf(flow).find((box) => box.id === id)?.text ?? id;
  return oneLine(label) || "a box without words";
}

export function describe(flow: Flow, { kind, id }: Selection): string {
  if (kind === "box") return nameOf(flow, id) + ", box";
  if (kind === "group") return nameOf(flow, id) + ", group";
  const edge = flow.model.edges.find((one) => one.id === id);
  if (!edge) return "Arrow";
  const words = oneLine(edge.text);
  return `Arrow from ${nameOf(flow, edge.start)} to ${nameOf(flow, edge.end)}${words ? ": " + words : ""}`;
}

export function exists(flow: Flow, { kind, id }: Selection) {
  if (kind === "group") return flow.model.subgraphs.some((one) => one.id === id);
  return kind === "arrow" ? flow.model.edges.some((one) => one.id === id) : boxesOf(flow).some((one) => one.id === id);
}
