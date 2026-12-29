import { unwatchFile, watchFile } from "node:fs";
import type { ServerResponse } from "node:http";
import { relative, sep } from "node:path";
import { type FSWatcher, watch } from "chokidar";
import type { DocEvent } from "../core/types.js";
import type { SyncProgress } from "../core/progress.js";
import { SECURITY_HEADERS } from "./http.js";
import { isDocPath } from "./store.js";

const HEARTBEAT_MS = 25_000;
const LOOK_EVERY_MS = 1_000;

const lineOf = (event: DocEvent): string => `data: ${JSON.stringify(event)}\n\n`;

/** Watches the folder and tells every open page what changed. */
export class DocEvents {
  private readonly clients = new Set<ServerResponse>();
  private readonly heartbeat = setInterval(() => this.broadcast(": keep-alive\n\n"), HEARTBEAT_MS);

  private readonly onSettings = (): void => this.mirrorChanged();
  private problem: DocEvent | null = null;
  private progress: DocEvent | null = null;

  private constructor(
    private readonly watcher: FSWatcher,
    private readonly settings: readonly string[],
  ) {
    this.heartbeat.unref();
    // Looks at the time of each file, which also works while there is none yet.
    for (const file of settings) watchFile(file, { interval: LOOK_EVERY_MS, persistent: false }, this.onSettings);
  }

  /**
   * `settings` are the files that say how the copy of a space is doing. The command line writes them too. `onChange` gets
   * every doc that changed, for its history.
   */
  static async start(root: string, settings: readonly string[] = [], onChange: (path: string) => void = () => undefined): Promise<DocEvents> {
    const toPath = (file: string): string => relative(root, file).split(sep).join("/");
    const watcher = watch(root, {
      ignoreInitial: true,
      followSymlinks: false,
      ignored: (file) => toPath(file).split("/").some((part) => part === "node_modules" || (part.startsWith(".") && part !== "..")),
      awaitWriteFinish: { stabilityThreshold: 80, pollInterval: 20 },
    });
    const events = new DocEvents(watcher, settings);
    const forward = (type: DocEvent["type"]) => (file: string) => {
      const path = toPath(file);
      if (!isDocPath(path)) return;
      onChange(path);
      events.send({ type, path });
    };
    watcher.on("add", forward("added")).on("change", forward("changed")).on("unlink", forward("removed"));
    watcher.on("error", (error) => process.stderr.write(`galley: watching the folder failed: ${String(error)}\n`));
    await new Promise<void>((resolve) => watcher.once("ready", resolve));
    return events;
  }

  subscribe(response: ServerResponse): void {
    response.writeHead(200, { ...SECURITY_HEADERS, "content-type": "text/event-stream", "cache-control": "no-store" });
    response.write("retry: 1000\n\n");
    this.clients.add(response);
    if (this.problem) response.write(lineOf(this.problem));
    if (this.progress) response.write(lineOf(this.progress));
    response.on("close", () => this.clients.delete(response));
  }

  async close(): Promise<void> {
    clearInterval(this.heartbeat);
    for (const file of this.settings) unwatchFile(file, this.onSettings);
    for (const client of this.clients) client.end();
    await this.watcher.close();
  }

  mirrorChanged(): void {
    this.send({ type: "mirror", path: "" });
  }

  /** The mirror runs one operation at a time. A new tab picks up the latest count. */
  report(progress: SyncProgress | null): void {
    if (!progress && !this.progress) return;
    const event: DocEvent = { type: "progress", path: "", progress };
    this.progress = progress ? event : null;
    this.send(event);
  }

  /** Old versions cannot be kept. A page that opens later hears it too. */
  historyFailed(message: string): void {
    this.problem = { type: "history", path: "", message };
    this.send(this.problem);
  }

  private send(event: DocEvent): void {
    this.broadcast(lineOf(event));
  }

  private broadcast(message: string): void {
    for (const client of this.clients) client.write(message);
  }
}
