import { unwatchFile, watchFile } from "node:fs";
import type { ServerResponse } from "node:http";
import { relative, sep } from "node:path";
import { type FSWatcher, watch } from "chokidar";
import type { DocEvent } from "../core/types.js";
import type { SyncProgress } from "../core/progress.js";
import { SECURITY_HEADERS } from "./http.js";
import { liveFile, readLiveEdits } from "./live.js";
import { type DocStore, isDocPath } from "./store.js";

const HEARTBEAT_MS = 25_000;
const LOOK_EVERY_MS = 1_000;
const LIVE_CHECK_MS = 150;

const lineOf = (event: DocEvent): string => `data: ${JSON.stringify(event)}\n\n`;

/** Watches the folder and tells every open page what changed. */
export class DocEvents {
  private readonly clients = new Set<ServerResponse>();
  private readonly heartbeat = setInterval(() => this.broadcast(": keep-alive\n\n"), HEARTBEAT_MS);

  private readonly onSettings = (): void => this.mirrorChanged();
  private problem: DocEvent | null = null;
  private progress: DocEvent | null = null;
  private readonly registry = liveFile();
  /** Last snapshot sent to each tab. An empty string means it has no live reports to clear. */
  private readonly activity = new Map<ServerResponse, string>();
  private reading?: Promise<void>;
  private readAgain = false;
  private expiry?: NodeJS.Timeout;

  private constructor(
    private readonly store: DocStore,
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
  static async start(store: DocStore, settings: readonly string[] = [], onChange: (path: string) => void = () => undefined): Promise<DocEvents> {
    const { root } = store;
    const toPath = (file: string): string => relative(root, file).split(sep).join("/");
    const watcher = watch(root, {
      ignoreInitial: true,
      followSymlinks: false,
      ignored: (file) => toPath(file).split("/").some((part) => part === "node_modules" || (part.startsWith(".") && part !== "..")),
      awaitWriteFinish: { stabilityThreshold: 80, pollInterval: 20 },
    });
    const events = new DocEvents(store, watcher, settings);
    const forward = (type: DocEvent["type"]) => (file: string) => {
      const path = toPath(file);
      if (!isDocPath(path)) return;
      onChange(path);
      events.send({ type, path });
      if (type === "removed" && (events.expiry || events.reading)) events.refreshActivity();
    };
    watcher.on("add", forward("added")).on("change", forward("changed")).on("unlink", forward("removed"));
    watcher.on("error", (error) => process.stderr.write(`galley: watching the folder failed: ${String(error)}\n`));
    await new Promise<void>((resolve) => watcher.once("ready", resolve));
    return events;
  }

  subscribe(response: ServerResponse, includeActivity = false): void {
    response.writeHead(200, { ...SECURITY_HEADERS, "content-type": "text/event-stream", "cache-control": "no-store" });
    response.write("retry: 1000\n\n");
    this.clients.add(response);
    if (this.problem) response.write(lineOf(this.problem));
    if (this.progress) response.write(lineOf(this.progress));
    if (includeActivity) {
      if (!this.activity.size) watchFile(this.registry, { interval: LIVE_CHECK_MS, persistent: false }, this.refreshActivity);
      this.activity.set(response, "");
      this.refreshActivity();
    }
    response.on("close", () => {
      this.clients.delete(response);
      if (this.activity.delete(response) && !this.activity.size) this.stopActivity();
    });
  }

  async close(): Promise<void> {
    clearInterval(this.heartbeat);
    this.stopActivity();
    for (const file of this.settings) unwatchFile(file, this.onSettings);
    for (const client of this.clients) client.end();
    await Promise.all([this.watcher.close(), this.reading]);
  }

  private stopActivity(): void {
    unwatchFile(this.registry, this.refreshActivity);
    clearTimeout(this.expiry);
    this.expiry = undefined;
    this.activity.clear();
  }

  /** A write or reconnect during a read needs just one more look at the latest file. */
  private readonly refreshActivity = (): void => {
    if (!this.activity.size) return;
    if (this.reading) {
      this.readAgain = true;
      return;
    }
    this.reading = this.readActivity().finally(() => {
      this.reading = undefined;
      if (this.readAgain) {
        this.readAgain = false;
        this.refreshActivity();
      }
    });
  };

  private async readActivity(): Promise<void> {
    const reports = await readLiveEdits(this.store).catch(() => {
      process.stderr.write("galley: could not read live edits. Clearing current reports.\n");
      return [];
    });
    if (this.readAgain || !this.activity.size) return;
    const now = Date.now();
    const activity = reports.filter((edit) => edit.expiresAt > now);
    clearTimeout(this.expiry);
    this.expiry = undefined;
    if (activity.length) {
      const firstExpiry = Math.min(...activity.map((edit) => edit.expiresAt));
      this.expiry = setTimeout(this.refreshActivity, firstExpiry - now).unref();
    }
    const frame = lineOf({ type: "activity", path: "", activity });
    const current = activity.length ? frame : "";
    for (const [client, previous] of this.activity) {
      if (previous === current) continue;
      client.write(frame);
      this.activity.set(client, current);
    }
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
