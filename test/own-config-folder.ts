import { getDefaultResultOrder, setDefaultResultOrder } from "node:dns";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// Test files run at the same time, and which doc owns a page is stored per computer. Each file gets its own.
const folder = mkdtempSync(join(tmpdir(), "galley-config-"));
process.env["XDG_CONFIG_HOME"] = folder;
afterAll(() => rmSync(folder, { recursive: true, force: true }));

// The fake Confluence server listens on 127.0.0.1. Downloads use localhost as a separate origin.
const order = getDefaultResultOrder();
setDefaultResultOrder("ipv4first");
afterAll(() => setDefaultResultOrder(order));
