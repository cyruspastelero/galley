import type { Drawing } from "./engine.js";
import { PAPER } from "./pen.js";

/** Marks a file as ours, so drawing it again may replace it. */
export const MADE_BY = 'data-made-by="galley"';

/** A drawing as a file of its own. It has a white page, because ink on a dark one cannot be read. */
export function svgFile({ svg }: Pick<Drawing, "svg">): string {
  const [x, y, width, height] = (/ viewBox="([^"]*)"/.exec(svg)?.[1] ?? "0 0 0 0").split(/[ ,]+/);
  const page = `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${PAPER}"/>`;
  return `${svg.replace(/^<svg([^>]*)>/, (_, attrs: string) => `<svg ${MADE_BY}${attrs}>${page}`)}\n`;
}
