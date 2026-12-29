import { useEffect, useState } from "react";
import { diagramSvg } from "../images";
import { measure, type Picture } from "./geometry";

export interface Problem {
  line: number;
  message: string;
}

/** What is wrong with a text that cannot be drawn. */
export async function problemIn(text: string, error: unknown): Promise<Problem> {
  const { checkDiagram } = await import("../../../src/sketch/lint");
  try {
    const found = (await checkDiagram(text)).findings.find(({ level }) => level === "error");
    // Some advice names commands, which are of no use here.
    if (found) return { line: found.line, message: found.message.replace("a node id", "the name of a box") + (found.fix.includes("`galley") ? "" : " " + found.fix) };
  } catch {
    // The drawing's own error says more than a failed check.
  }
  return { line: 1, message: error instanceof Error ? error.message : "This diagram cannot be drawn." };
}

const PAUSE = 120;

/** Draws the text a moment after it changes. The last good drawing stays while the text has a problem. */
export function useDrawing(text: string, path: string) {
  const [drawing, setDrawing] = useState<{ text?: string; picture?: Picture; problem?: Problem }>({});
  useEffect(() => {
    let isCurrent = true;
    const timer = setTimeout(
      async () => {
        try {
          const picture = measure(await diagramSvg(text, path));
          if (isCurrent) setDrawing({ text, picture });
        } catch (error) {
          const problem = await problemIn(text, error);
          if (isCurrent) setDrawing(({ picture }) => ({ text, picture, problem }));
        }
      },
      drawing.text === undefined ? 0 : PAUSE,
    );
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [text, path]);
  return { ...drawing, isCurrent: drawing.text === text };
}
