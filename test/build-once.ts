import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, rmdirSync, statSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";

// Keep test output beside dist so CLI paths still reach the skills. A test run must never replace the bundled engines.
const OUTPUT = ".galley-test-dist";
export const compiled = (file: string): string => resolve(OUTPUT, file);
const LOCK = "node_modules/.galley-test-build";
const STALE_MS = 60_000;
const madeAt = (file: string): number => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;

function isBuilt(): boolean {
  const settings = Math.max(madeAt("tsconfig.json"), madeAt("tsconfig.build.json"));
  const sources = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".ts") || name.endsWith(".cjs"));
  return sources.every((name) => madeAt(compiled(name.replace(/\.ts$/, ".js"))) > Math.max(settings, madeAt(join("src", name))));
}

function lock(): boolean {
  try {
    mkdirSync(LOCK);
    return true;
  } catch (error: unknown) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    if (Date.now() - madeAt(LOCK) > STALE_MS) rmdirSync(LOCK);
    return false;
  }
}

/**
 * Some tests run the built command. It is built before all of them, and only when something changed: a command that starts
 * during a build reads half-written files. Several test runs can start at the same time.
 */
export default async function buildOnce(): Promise<void> {
  while (!lock()) await new Promise((resolve) => setTimeout(resolve, 100));
  try {
    if (!isBuilt()) execFileSync("node", ["node_modules/typescript/bin/tsc", "-p", "tsconfig.build.json", "--outDir", OUTPUT], { stdio: "inherit" });
    if (existsSync("dist/web") && !lstatSync(compiled("web"), { throwIfNoEntry: false })) symlinkSync(resolve("dist/web"), compiled("web"), "junction");
  } finally {
    rmdirSync(LOCK);
  }
}
