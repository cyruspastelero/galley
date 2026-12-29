import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { vi } from "vitest";
import type { AdfNode } from "../src/confluence/adf.js";
import { ConfluenceClient } from "../src/confluence/client.js";
import { configFolder } from "../src/confluence/config-folder.js";
import { Importer } from "../src/confluence/import.js";
import { PageLinks } from "../src/confluence/links.js";
import type { MirrorView } from "../src/confluence/mirror.js";
import type { PushPlan, PushResult } from "../src/confluence/push.js";
import { type RunningServer, startServer } from "../src/server/server.js";
import { DocStore } from "../src/server/store.js";
import { startFakeConfluence } from "./fake-confluence.js";
import { keyOf } from "./key-of.js";

export const SITE = "acme.atlassian.net";
const realFetch = globalThis.fetch;

interface Answer<T> {
  status: number;
  body: T & { code?: string; error?: string };
}

const paragraph = (value: string): AdfNode => ({ type: "paragraph", content: value ? [{ type: "text", text: value }] : [] });

/** Galley open on an empty folder, and Sam's personal space: Overview > (Plans > (Refunds, Payouts), Old notes). */
export async function openKit() {
  const around = await realpath(await mkdtemp(join(tmpdir(), "galley-mirror-")));
  const root = join(around, "docs");
  await mkdir(root);
  const fake = await startFakeConfluence();
  connectAs(SITE);
  vi.spyOn(ConfluenceClient, "connect").mockImplementation(async (credentials, pace = null) => {
    const client = new ConfluenceClient(credentials, fake.url, fake.url, ({ hostname }) => hostname === "localhost", pace);
    return { client, person: await client.me() };
  });
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
    if (!["127.0.0.1", "localhost"].includes(new URL(input).hostname)) throw new Error(`A test tried to reach ${input}`);
    return realFetch(input, init);
  });
  fake.homes.set("7", "200");
  let server: RunningServer = await startServer(root, 0);

  const addPage = (id: string, title: string, body: string, parentId = "", content: AdfNode[] = [paragraph(body)]): void =>
    void fake.pages.set(id, { id, title, spaceId: "7", version: 3, body: { type: "doc", version: 1, content }, ...(parentId ? { parentId } : {}) });
  addPage("200", "Overview", "welcome");
  addPage("201", "Plans", "all plans", "200");
  addPage("202", "Refunds", "refund text", "201");
  addPage("203", "Payouts", "payout text", "201");
  addPage("204", "Old notes", "old text", "200");

  async function ask<T = object>(method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<Answer<T>> {
    const response = await fetch(server.url + path, { method, headers: { "x-galley": keyOf(server) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: (await response.json()) as Answer<T>["body"] };
  }
  const read = (path: string): Promise<string> => readFile(join(root, path), "utf8");
  const put = async (path: string, markdown: string): Promise<void> => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), markdown);
  };
  const mirror = async (method: "GET" | "POST", action = "", body: object = {}): Promise<MirrorView> => {
    const answer = await ask<{ mirror: MirrorView }>(method, `/api/mirror${action && `/${action}`}`, method === "GET" ? undefined : body);
    if (answer.status !== 200) throw new Error(`${answer.body.code}: ${answer.body.error}`);
    return answer.body.mirror;
  };

  return {
    root,
    fake,
    ask,
    read,
    put,
    addPage,
    /** Earlier imports saved a publish link without the account or source required for Update original. */
    importLegacy: async (id: string) => {
      const { client } = await ConfluenceClient.connect({ site: SITE, email: "sam@example.com", token: "test" });
      return new Importer(client, SITE, await DocStore.open(root), new PageLinks(root)).run(id, { folder: "", children: true });
    },
    server: () => server,
    /** Opens Galley again, on this folder or another one. */
    reopen: async (folder = root, options = {}): Promise<void> => {
      await server.close();
      server = await startServer(folder, 0, options);
    },
    start: () => mirror("POST", "start"),
    sync: () => mirror("POST", "sync"),
    setSynced: (isSynced: boolean) => mirror("POST", "synced", { isSynced }),
    resolve: (path: string) => mirror("POST", "resolve", { path }),
    view: () => mirror("GET"),
    plan: async (): Promise<PushPlan> => (await ask<PushPlan>("GET", "/api/confluence/push")).body,
    push: async (): Promise<PushResult> => {
      const { body } = await ask<PushPlan>("GET", "/api/confluence/push");
      return (await ask<PushResult>("POST", "/api/confluence/push", { approval: body.approval, pictures: {} })).body;
    },
    edit: async (path: string, from: string, to: string): Promise<void> => {
      const before = await read(path);
      if (!before.includes(from)) throw new Error(`"${path}" does not have "${from}".`);
      await put(path, before.replace(from, to));
    },
    /** Every doc here, and what is in the trash of the mirror. */
    docs: async (): Promise<string[]> => (await readdir(root, { recursive: true })).filter((path) => path.endsWith(".md") && !path.includes(".galley")).sort(),
    trashed: async (): Promise<string[]> => {
      const paths = (await readdir(root, { recursive: true })).filter((path) => path.endsWith(".md") && path.includes(".galley/trash/"));
      return Promise.all(paths.map(read));
    },
    /** Somebody saves a page in Confluence. */
    editPage: (id: string, body: string, title?: string): void => {
      const page = fake.pages.get(id)!;
      fake.pages.set(id, { ...page, title: title ?? page.title, version: page.version + 1, body: { type: "doc", version: 1, content: [paragraph(body)] } });
    },
    movePage: (id: string, parentId: string): void => void fake.pages.set(id, { ...fake.pages.get(id)!, parentId }),
    /** To Confluence's trash. The pages under it move up. */
    deletePage: (id: string): void => {
      const page = fake.pages.get(id)!;
      for (const child of [...fake.pages.values(), ...fake.folders.values()]) if (child.parentId === id) child.parentId = page.parentId ?? "";
      fake.trash.set(id, page);
      fake.pages.delete(id);
    },
    bodyOf: (id: string): string => JSON.stringify(fake.pages.get(id)?.body),
    byTitle: (title: string) => [...fake.pages.values()].find((page) => page.title === title),
    writes: () => fake.requests.filter(({ method }) => method !== "GET").length,
    settingsFile: join(configFolder(), "mirrors.json"),
    linksFile: join(configFolder(), "pages.json"),
    close: async (): Promise<void> => {
      await server.close();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await fake.close();
      await rm(around, { recursive: true, force: true });
      for (const file of ["mirrors.json", "pages.json"]) await rm(join(configFolder(), file), { force: true });
    },
  };
}
export type Kit = Awaited<ReturnType<typeof openKit>>;

/** The login comes from the environment, so no test can read an account file or the Keychain. Empty for none. */
export function connectAs(site: string): void {
  vi.stubEnv("GALLEY_CONFLUENCE_SITE", site);
  vi.stubEnv("GALLEY_CONFLUENCE_EMAIL", site && "sam@example.com");
  vi.stubEnv("GALLEY_CONFLUENCE_TOKEN", site && "not-a-real-token");
}
export const kinds = (steps: { action?: string; kind?: string; title: string }[]): string[] => steps.map(({ action, kind, title }) => `${action ?? kind} ${title}`);
