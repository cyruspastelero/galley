import type { ServerResponse } from "node:http";
import type { Mirror, Session } from "../confluence/mirror.js";
import { PublishError } from "../confluence/publish.js";
import { HttpError, requireString, sendJson } from "./http.js";
import { warn } from "./warnings.js";

/** Closing Galley does not wait longer than this for an answer from Confluence. */
const CLOSE_WAIT_MS = 3_000;

/** The copy of the reader's space, and the timer that keeps it up to date. */
export class MirrorRoutes {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly mirror: Mirror,
    private readonly connect: (site?: string | null) => Promise<Session>,
    private readonly onError: (error: unknown) => void = () => undefined,
  ) {}

  async read(response: ServerResponse): Promise<void> {
    sendJson(response, 200, { mirror: await this.mirror.view() });
  }

  /** `site` is the one the reader chose. A copy that is there already stays with its own. */
  async start(body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    const site = body["site"] === undefined || body["site"] === null ? null : requireString(body, "site");
    const session = await this.connect(site);
    await this.mirror.start(session);
    await this.read(response);
  }

  async sync(response: ServerResponse): Promise<void> {
    const session = await this.connect().catch(async (error: unknown) => {
      await this.mirror.fail(error);
      throw error;
    });
    await this.mirror.sync(session);
    await this.read(response);
  }

  async setSynced(body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    const { isSynced } = body;
    if (typeof isSynced !== "boolean") throw new HttpError(400, '"isSynced" must be true or false.');
    await this.mirror.setSynced(isSynced, isSynced ? await this.connect() : null);
    await this.read(response);
  }

  async add(body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    const under = body["under"] === undefined || body["under"] === null ? null : requireString(body, "under");
    const underId = body["underId"] === undefined ? undefined : requireString(body, "underId");
    if (underId !== undefined && !under) throw new HttpError(400, "Choose a folder or page for this ID.");
    sendJson(response, 200, { path: await this.mirror.add(requireString(body, "path"), under, underId) });
  }

  async copy(body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    sendJson(response, 200, await this.mirror.copy(requireString(body, "path")));
  }

  async resolve(body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    const path = requireString(body, "path");
    await this.mirror.resolve(path, await this.connect());
    await this.read(response);
  }

  async putBack(body: Record<string, unknown>, response: ServerResponse): Promise<void> {
    const path = requireString(body, "path");
    await this.mirror.putBack(path, await this.connect());
    await this.read(response);
  }

  /** Syncs now and then again every `everyMs`, for as long as Galley runs. */
  schedule(everyMs: number): void {
    this.timer = setInterval(() => void this.tick(), everyMs);
    this.timer.unref();
    void this.tick();
  }

  private async tick(): Promise<void> {
    try {
      // Looked up each time, because the command line can make the mirror or turn it off.
      const record = await this.mirror.record();
      if (!record?.isSynced) return;
      const session = await this.connect().catch(async (error: unknown) => {
        await this.mirror.fail(error);
        return null;
      });
      if (session) await this.mirror.sync(session, 0);
    } catch (error: unknown) {
      this.onError(error);
      // The mirror keeps the reason for the app to show. Being busy only means that another sync is doing the work.
      if (error instanceof PublishError && ["busy", "unsynced", "damaged"].includes(error.code)) return;
      warn("sync", error);
    }
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await Promise.race([this.mirror.stop(), new Promise<void>((resolve) => setTimeout(resolve, CLOSE_WAIT_MS).unref())]);
  }
}
