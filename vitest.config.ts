import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

// Tests must never read or write the page links and account of the person running them.
export default defineConfig({
  test: {
    env: { XDG_CONFIG_HOME: mkdtempSync(join(tmpdir(), "galley-config-")) },
    setupFiles: ["test/own-config-folder.ts"],
    // Atlassian's schema and jsdom are slow to load on a busy machine.
    testTimeout: 30_000,
    maxWorkers: 3,
  },
});
