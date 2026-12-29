import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

// Tests must never read or write the page links and account of the person running them.
export default defineConfig({
  test: {
    env: { XDG_CONFIG_HOME: mkdtempSync(join(tmpdir(), "galley-config-")) },
    globalSetup: ["test/build-once.ts"],
    setupFiles: ["test/own-config-folder.ts"],
    // The drawing kit has its own tests, run with `node --test assets/sketch/sample/kit.test.mjs`.
    exclude: [...configDefaults.exclude, "assets/**"],
    // Atlassian's schema and jsdom are slow to load on a busy machine.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    maxWorkers: 3,
  },
});
