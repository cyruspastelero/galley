import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const css = readFileSync(new URL("tokens.css", import.meta.url), "utf8");
const [light, dark] = [css.slice(0, css.indexOf(':root[data-theme="dark"]')), css.slice(css.indexOf(':root[data-theme="dark"]'))] as const;

function colour(name: string, isDark: boolean): number[] {
  const find = (part: string) => new RegExp(`--${name}: ([^;]+);`).exec(part)?.[1];
  const value = (isDark ? find(dark) : undefined) ?? find(light) ?? find(css)!;
  const other = /^var\(--([\w-]+)\)$/.exec(value);
  if (other) return colour(other[1]!, isDark);
  const [h, s, l] = value.match(/[\d.]+/g)!.map(Number) as [number, number, number];
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    return l / 100 - (s / 100) * Math.min(l / 100, 1 - l / 100) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [channel(0), channel(8), channel(4)];
}
function contrast(a: number[], b: number[]) {
  const light = (rgb: number[]) => rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
  const [high, low] = [light(a), light(b)].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

test.each([false, true])("selected text can be read, and the selection seen on the page (dark: %s)", (isDark) => {
  expect(contrast(colour("ink", isDark), colour("selection", isDark))).toBeGreaterThan(7);
  expect(contrast(colour("page", isDark), colour("selection", isDark))).toBeGreaterThan(1.2);
  expect(readFileSync(new URL("style.css", import.meta.url), "utf8")).toMatch(/::selection \{\s*background: var\(--selection\);\s*color: var\(--ink\);/);
});
