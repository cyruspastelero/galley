import { isLine, type LiveEdit } from "../../src/core/live";
import type { Doc } from "../../src/core/types";
import "./reader-live.css";

interface Position {
  agent: string;
  line: number;
}

/** A previous block may be separated from this line by blank space or a hidden definition. */
function blockAt(doc: Doc, lines: string[], line: number) {
  if (!isLine(line) || !lines[line - 1]?.trim()) return -1;
  return doc.blocks.findIndex((block) => block.end !== undefined && block.line <= line && line <= block.end);
}

export function liveBlocks(doc: Doc, live?: readonly LiveEdit[]) {
  const groups = new Map<number, Position[]>();
  if (!live?.length) return groups;
  let lines: string[] | undefined;
  const now = Date.now();
  for (const { path, line, agent, expiresAt } of live) {
    if (path !== doc.path || line === null || expiresAt <= now) continue;
    lines ??= doc.markdown.split(/\r\n?|\n/);
    const index = blockAt(doc, lines, line);
    if (index < 0) continue;
    const positions = groups.get(index) ?? [];
    positions.push({ agent, line });
    groups.set(index, positions);
  }
  return groups;
}

/** Only an explicit request can scroll the saved preview. Never move the editor cursor. */
export function revealLiveLine(doc: Doc, line: number): boolean {
  const reader = document.querySelector<HTMLElement>(".reader");
  if (!reader || reader.dataset.path !== doc.path || reader.dataset.hash !== doc.hash || getComputedStyle(reader).display === "none") return false;
  const index = blockAt(doc, doc.markdown.split(/\r\n?|\n/), line);
  if (index < 0) return false;
  const block = reader.querySelector<HTMLElement>(`article > [data-block="${index}"]`);
  if (!block) return false;
  block.scrollIntoView({ block: block.offsetHeight > reader.clientHeight ? "start" : "center" });
  return true;
}

export function LiveMarker({ positions }: { positions: Position[] }) {
  const description = positions.map(({ agent, line }) => `${agent} on line ${line}`).join(", ");
  const first = positions[0]!.line;
  const together = positions.every(({ line }) => line === first);
  return (
    <span className="live-marker" role="note" aria-label={description} title={description} translate="no">
      {positions.slice(0, 2).map(({ agent, line }, index) => (
        <span className="live-person" key={index}>
          <bdi>{agent}</bdi>
          {!together && <span>Line {line}</span>}
        </span>
      ))}
      {positions.length > 2 && <span>+{positions.length - 2}</span>}
      {together && <span>Line {first}</span>}
    </span>
  );
}
