// Rebuilds everything made from assets/sketch: the font and icons the app draws with, then the asset list and its page.
// Run with `pnpm assets` after adding an icon.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runnerImport } from "vite";

const root = join(import.meta.dirname, "..");
const icons = join(root, "assets/sketch/icons");
const font = join(root, "assets/sketch/fonts/patrick-hand-latin-400-normal.woff2");
const generated = join(root, "src/sketch/assets.generated.ts");

const load = async (path) => (await runnerImport(join(root, path), { configFile: false, logLevel: "error" })).module;

async function drawnIcons() {
  const { serializeIcon } = await load("src/sketch/icon-source.ts");
  const list = existsSync(join(icons, "index.json")) ? JSON.parse(readFileSync(join(icons, "index.json"), "utf8")) : {};
  const place = Object.keys(list);
  const names = readdirSync(icons).filter((file) => file.endsWith(".svg")).map((file) => file.slice(0, -4)).sort((a, b) => place.indexOf(a) - place.indexOf(b));
  return Object.fromEntries(names.map((name) => [name, { body: serializeIcon(readFileSync(join(icons, `${name}.svg`), "utf8")), use: list[name]?.use ?? "", group: list[name]?.group ?? "", also: list[name]?.also ?? [] }]));
}

const table = JSON.parse(execFileSync(join(root, "node_modules/.bin/mermaid"), ["font-table", font], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
const { ascent, descent, lineGap, regular } = table;
writeFileSync(
  generated,
  `// Made by \`pnpm assets\` from assets/sketch. Do not edit.
export const PATRICK_HAND = ${JSON.stringify({ metrics: { ascent, descent, lineGap, regular }, woff2: readFileSync(font).toString("base64") })};
export const ICONS: Record<string, { body: string; use: string; group: string; also: string[] }> = ${JSON.stringify(await drawnIcons(), null, 1)};
`,
);
const { writePages } = await load("scripts/diagram-pages.ts");
await writePages(root);
