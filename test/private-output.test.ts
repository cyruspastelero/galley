import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { openBrowser } from "../src/cli/browser.js";
import { writeClipboard } from "../src/cli/clipboard.js";
import { describeError } from "../src/cli/output.js";
import { ConfluenceClient } from "../src/confluence/client.js";

const marker = "private-draft-sample";

afterEach(() => vi.unstubAllEnvs());

it.skipIf(process.platform === "win32")("browser and clipboard helpers cannot inherit Galley credentials", async () => {
  const folder = await mkdtemp(join(tmpdir(), "galley-desktop-"));
  try {
    vi.stubEnv("PATH", folder);
    vi.stubEnv("GALLEY_CONFLUENCE_SITE", "sample.atlassian.net");
    vi.stubEnv("GALLEY_CONFLUENCE_EMAIL", "reader@example.test");
    vi.stubEnv("GALLEY_CONFLUENCE_TOKEN", marker);
    vi.stubEnv("galley_confluence_token", marker);
    const browser = process.platform === "darwin" ? "open" : "xdg-open";
    const clipboard = process.platform === "darwin" ? "osascript" : process.env["WAYLAND_DISPLAY"] ? "wl-copy" : "xclip";
    for (const command of [browser, clipboard]) {
      const sink = command === clipboard ? "/bin/cat >/dev/null\n" : "";
      const contents = '#!/bin/sh\n' + sink +
        'if /usr/bin/env | /usr/bin/grep -qi "^galley_confluence_"; then echo exposed; else echo clean; fi > "$0.result"\n';
      await writeFile(join(folder, command), contents, { mode: 0o700 });
    }
    openBrowser(join(folder, "local.html"));
    await writeClipboard("", "local");
    await vi.waitFor(async () => {
      const states = await Promise.all([browser, clipboard].map((command) => readFile(join(folder, command + ".result"), "utf8")));
      expect(states.map((s) => s.trim())).toEqual(["clean", "clean"]);
    });
    expect(process.env["GALLEY_CONFLUENCE_TOKEN"]).toBe(marker);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === "win32")("a clipboard failure cannot echo the document on stderr", async () => {
  const folder = await mkdtemp(join(tmpdir(), "galley-clipboard-"));
  try {
    vi.stubEnv("PATH", folder);
    vi.stubEnv("WAYLAND_DISPLAY", "");
    const command = process.platform === "darwin" ? "osascript" : "xclip";
    await writeFile(join(folder, command), "#!/bin/sh\n/bin/cat >&2\nexit 1\n", { mode: 0o700 });
    const result = writeClipboard("", marker);
    await expect(result).rejects.toThrow("clipboard");
    await expect(result).rejects.not.toThrow(marker);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

it("does not repeat unrecognized command options", () => {
  const problem = describeError(Object.assign(new Error(marker), { code: "ERR_PARSE_ARGS_UNKNOWN_OPTION" }));
  expect(problem.code).toBe("usage");
  expect(problem.message).not.toContain(marker);
  expect(problem.message).toContain("galley --help");
});

it("does not return raw exception text from a failed CLI command", () => {
  expect(describeError(new Error(marker))).toEqual({ code: "failed", message: "Galley could not finish that command." });
});

it.each(["detail", "malformed", "body"] as const)("keeps private Confluence content out of errors for %s", async (scenario) => {
  const server = createServer((_request, reply) => {
    if (scenario === "detail") return void reply.writeHead(400).end(JSON.stringify({ errors: [{ detail: marker }] }));
    if (scenario === "malformed") return void reply.end(marker);
    reply.end(JSON.stringify({
      id: "12", title: "Example", version: { number: 1 }, spaceId: "7", authorId: "13", status: "current",
      body: { atlas_doc_format: { value: marker } },
    }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const client = new ConfluenceClient({ site: "sample.atlassian.net", email: "reader@example.test", token: "sample" }, base);
    const result = client.body("12");
    await expect(result).rejects.toMatchObject({ code: "confluence", status: scenario === "detail" ? 400 : 502 });
    await expect(result).rejects.not.toThrow(marker);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
