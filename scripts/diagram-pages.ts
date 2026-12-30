import { join } from "node:path";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { catalogue, iconGroups, wholeDiagram, type CatalogueItem, type Family, type IconItem } from "../src/sketch/catalogue.js";
import { drawDiagram } from "../src/sketch/engine.js";
import { examples } from "../src/sketch/examples.js";
import { builtInIcons } from "../src/sketch/icons.js";
import { svgFile } from "../src/sketch/svg-file.js";

export const PICTURES = "docs/images/diagrams";
const NOTE = "<!-- Made by `pnpm assets` from src/sketch/catalogue.ts. Do not edit. -->";

const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const pictureOf = ({ title }: Family, { name }: CatalogueItem): string => `${slug(title)}-${slug(name)}.svg`;
const isIcons = ({ title }: Family): boolean => title === "Icons";

/** Every file made from the catalogue, by its path in the repository. */
export async function pages(): Promise<Map<string, string>> {
  const families = catalogue();
  const files = new Map<string, string>([
    ["skills/galley-diagram/assets.md", agentPage(families)],
    ["docs/diagrams.md", readerPage(families)],
  ]);
  for (const family of families) {
    for (const item of family.items) files.set(`${PICTURES}/${pictureOf(family, item)}`, await picture(family, item));
  }
  for (const { kind, code } of examples) files.set(`${PICTURES}/example-${kind}.svg`, svgFile(await drawDiagram(code)));
  return files;
}

/** An icon alone needs no lettering, which keeps its file small. */
async function picture(family: Family, item: CatalogueItem): Promise<string> {
  if (!isIcons(family)) return svgFile(await drawDiagram(wholeDiagram(item)));
  return svgFile({ svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="48" height="48">${builtInIcons[item.name]!.body}</svg>` });
}

const isLong = ({ code }: CatalogueItem): boolean => code.includes("\n");
const fence = (code: string, language = ""): string => `\`\`\`${language}\n${code}\n\`\`\``;

function agentPage(families: Family[]): string {
  const line = (family: Family, item: CatalogueItem): string => {
    if (isIcons(family)) return `- \`${item.name}\`: ${item.use} (${(item as IconItem).also.join(", ")})`;
    return isLong(item) ? `**${item.name}.** ${item.use}\n\n${fence(item.code, "mermaid")}\n` : `- ${item.name}: \`${item.code}\` ${item.use}`;
  };
  const lines = (family: Family, items: CatalogueItem[]): string => items.map((item) => line(family, item)).join("\n");
  const listOf = (family: Family): string =>
    isIcons(family) ? iconGroups(family.items as IconItem[]).map(({ title, items }) => `### ${title}\n\n${lines(family, items)}`).join("\n\n") : lines(family, family.items);
  const sections = families.map((family) => `## ${family.title}\n\n${family.about}${isIcons(family) ? " For example: `A[sketch:lock Sign in]`" : ""}\n\n${listOf(family).trimEnd()}\n`);
  return `${NOTE}\n\n# Everything a diagram can be drawn with\n\nFor whole diagrams to start from, run \`galley draw --example\`.\n\n${sections.join("\n")}`;
}

function readerPage(families: Family[]): string {
  const inTable = (code: string): string => `\`${code.replaceAll("|", "\\|")}\``;
  const row = (family: Family, item: CatalogueItem): string => `| ![${item.name}](images/diagrams/${pictureOf(family, item)}) | ${item.name} | ${item.use} | ${inTable(item.code)} |`;
  const section = (family: Family): string => {
    const long = family.items.filter(isLong).map((item) => `### ${item.name}\n\n${item.use}\n\n![${item.name}](images/diagrams/${pictureOf(family, item)})\n\n${fence(item.code)}`);
    const table = (items: CatalogueItem[]): string => `| Drawing | Name | When to use it | Mermaid |\n|---|---|---|---|\n${items.map((item) => row(family, item)).join("\n")}`;
    const short = family.items.filter((item) => !isLong(item));
    const tables = isIcons(family) ? iconGroups(short as IconItem[]).map(({ title, items }) => `### ${title}\n\n${table(items)}`) : short.length ? [table(short)] : [];
    return [`## ${family.title}`, family.about, ...long, ...tables].join("\n\n");
  };
  const whole = examples.map(({ kind, use, code }) => `### ${kind}\n\n${use}\n\n![${kind}](images/diagrams/example-${kind}.svg)\n\n${fence(code)}`);
  return `${NOTE}

# Diagrams

Galley draws every \`mermaid\` block by hand, in one pen. You write plain Mermaid, and this page shows all it can be drawn with.
To see one of your own, run \`galley draw plan.md\`. For Mermaid's own look, start a diagram with this:

${fence("---\nconfig:\n  look: classic\n---")}

## Diagrams to start from

\`galley draw --example flow\` prints one of these.

${whole.join("\n\n")}

${families.map(section).join("\n\n")}
`;
}

export async function writePages(root: string): Promise<void> {
  mkdirSync(join(root, PICTURES), { recursive: true });
  for (const old of readdirSync(join(root, PICTURES))) rmSync(join(root, PICTURES, old));
  for (const [path, text] of await pages()) writeFileSync(join(root, path), text);
}
