import { parse as parseYaml } from "yaml";

export interface SplitDoc {
  data: Record<string, unknown>;
  /** Set when the frontmatter is not valid YAML. */
  error: string | null;
  /** The document with frontmatter blanked out, so line numbers still match the file. */
  body: string;
  /** The document without frontmatter. */
  text: string;
}

const FENCED = /^---[ \t]*\r?\n((?:[^\n]*\n)*?)---[ \t]*(?:\r?\n|$)/;
const KEY = /^(?:[\w-]+|"[^"\n]*"|'[^'\n]*')[ \t]*:(?:\s|$)/;

/**
 * Two horizontal rules look like frontmatter fences. Metadata starts with a key, after any blank lines and comments, and
 * has no Markdown headings. When in doubt it is content: showing too much is a smaller mistake than losing text.
 */
function isMetadata(yaml: string): boolean {
  if (/^#{2,6}\s/m.test(yaml) || /^\s*\n# /.test(yaml)) return false;
  const first = yaml.split(/\r?\n/).find((line) => line.trim() !== "" && !line.startsWith("#"));
  return first === undefined ? !/\S/.test(yaml) : KEY.test(first);
}

export function splitFrontmatter(markdown: string): SplitDoc {
  const { source, block, yaml } = findBlock(markdown);
  if (!block) return { data: {}, error: null, body: source, text: source.trimStart() };
  const rest = source.slice(block.length);
  return { ...readYaml(yaml), body: "\n".repeat(block.split("\n").length - 1) + rest, text: rest.trimStart() };
}

/** The document without frontmatter. Never reads the YAML, which a hostile doc can make slow. */
export function withoutFrontmatter(markdown: string): string {
  const { source, block } = findBlock(markdown);
  return source.slice(block.length).trimStart();
}

function findBlock(markdown: string): { source: string; block: string; yaml: string } {
  const source = markdown.replace(/^\uFEFF/, "");
  const [block = "", yaml = ""] = FENCED.exec(source) ?? [];
  return block && isMetadata(yaml) ? { source, block, yaml } : { source, block: "", yaml: "" };
}

function readYaml(yaml: string): Pick<SplitDoc, "data" | "error"> {
  try {
    const data: unknown = parseYaml(yaml);
    const isMapping = typeof data === "object" && data !== null && !Array.isArray(data);
    return { data: isMapping ? (data as Record<string, unknown>) : {}, error: null };
  } catch (error: unknown) {
    return { data: {}, error: error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error) };
  }
}
