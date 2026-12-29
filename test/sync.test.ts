import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { importPages, push } from "../src/cli/confluence.js";
import { htmlToAdf } from "../src/confluence/adf.js";
import { ConfluenceClient, type Credentials } from "../src/confluence/client.js";
import type { ImportedPage } from "../src/confluence/import.js";
import type { PushPlan, PushResult } from "../src/confluence/push.js";
import { type RunningServer, startServer } from "../src/server/server.js";
import { startFakeConfluence } from "./fake-confluence.js";
import { keyOf } from "./key-of.js";

// The saved login is replaced as a whole, so nothing here can read the account file or the Keychain.
const login = vi.hoisted(() => ({ load: vi.fn<() => Promise<{ site: string } | null>>() }));
vi.mock("../src/confluence/settings.js", async (original) => {
  const refuse = (): never => {
    throw new Error("A test tried to change the saved login.");
  };
  const listAccounts = async () => [await login.load()].filter((account) => account !== null);
  return { ...(await original<object>()), loadCredentials: login.load, listAccounts, saveCredentials: refuse, forgetCredentials: refuse };
});

const SITE = "acme.atlassian.net";
const CREDENTIALS: Credentials = { site: SITE, email: "sam@example.com", token: "not-a-real-token" };
const DIAGRAM = "```mermaid\nflowchart TD\n  A --> B\n```\n";
const realFetch = globalThis.fetch;
let root: string;
let fake: Awaited<ReturnType<typeof startFakeConfluence>>;
let server: RunningServer;
let printed: string;

beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "galley-sync-"));
  fake = await startFakeConfluence();
  // Connecting normally goes to the site in the credentials. Here it always goes to the fake.
  login.load.mockReset().mockResolvedValue(CREDENTIALS);
  vi.spyOn(ConfluenceClient, "connect").mockImplementation(async (credentials) => {
    const client = new ConfluenceClient(credentials, fake.url, fake.url, ({ hostname }) => hostname === "localhost");
    return { client, person: await client.me() };
  });
  // If that ever stops working, the test fails instead of reaching a real site.
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
    if (!["127.0.0.1", "localhost"].includes(new URL(input).hostname)) throw new Error(`A test tried to reach ${input}`);
    return realFetch(input, init);
  });
  printed = "";
  // Overview > (Plans > Refunds), and Overview > Old notes, in Sam's personal space.
  fake.homes.set("7", "200");
  addPage("200", "Overview", "welcome");
  addPage("201", "Plans", "all plans", "200");
  addPage("202", "Refunds", "refund text", "201");
  addPage("204", "Old notes", "old text", "200");
  server = await startServer(root, 0);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await server.close();
  await fake.close();
  await rm(root, { recursive: true });
});

const addPage = (id: string, title: string, body: string, parentId?: string): void =>
  void fake.pages.set(id, {
    id,
    title,
    spaceId: "7",
    version: 3,
    body: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: body }] }] },
    ...(parentId ? { parentId } : {}),
  });
const put = async (path: string, markdown: string): Promise<void> => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), markdown);
};
const edit = async (path: string, from: string, to: string): Promise<void> => put(path, (await readFile(join(root, path), "utf8")).replace(from, to));
const byTitle = (title: string) => [...fake.pages.values()].find((page) => page.title === title);
const writes = () => fake.requests.filter(({ method }) => method !== "GET").length;
const names = (steps: { action: string; title: string }[]) => steps.map(({ action, title }) => `${action} ${title}`);

interface Answer<T> {
  status: number;
  body: T;
}
async function ask<T = Record<string, unknown>>(method: "GET" | "POST", path: string, body?: unknown): Promise<Answer<T>> {
  const response = await fetch(server.url + path, {
    method,
    headers: { "x-galley": keyOf(server) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json()) as T };
}
const bring = (page: string | null = null) => ask<{ pages: ImportedPage[] }>("POST", "/api/confluence/import", { page });
const plan = async (space = "") => (await ask<PushPlan>("GET", `/api/confluence/push?space=${space}`)).body;
const apply = (approval: string, more: Record<string, unknown> = {}) =>
  ask<PushResult>("POST", "/api/confluence/push", { approval, pictures: {}, spaceId: "", ...more });

/** One change of each kind that a push can make without a move. */
async function changeDocs(): Promise<void> {
  await edit("overview/plans/refunds.md", "refund text", "better refund text");
  await rm(join(root, "overview/old-notes.md"));
  await put("overview/plans/fees.md", "# Fees\n\nnew text\n");
}

/** Only as much of a PNG as says how wide it is, which ends up on the page. */
function png(width: number): string {
  const bytes = Buffer.alloc(33);
  bytes.write("89504e470d0a1a0a0000000d49484452", "hex");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(100, 20);
  return bytes.toString("base64");
}

describe("importing in the app", () => {
  it("brings the personal space when no page is given", async () => {
    const { status, body } = await bring(null);
    expect(status).toBe(200);
    expect(body.pages.map(({ path, result }) => `${result} ${path}`)).toEqual([
      "created overview.md",
      "created overview/plans.md",
      "created overview/plans/refunds.md",
      "created overview/old-notes.md",
    ]);
    expect(await readFile(join(root, "overview/plans/refunds.md"), "utf8")).toContain("refund text");
    expect(writes()).toBe(0);
  });

  it("brings only the page that was asked for, and the pages under it", async () => {
    const { body } = await bring(`https://${SITE}/wiki/spaces/7/pages/201`);
    expect(body.pages.map(({ path }) => path)).toEqual(["plans.md", "plans/refunds.md"]);
  });

  it("explains an address that is on another site", async () => {
    expect(await bring("https://other.atlassian.net/wiki/spaces/7")).toMatchObject({ status: 409, body: { code: "wrong-site", error: expect.stringContaining(SITE) } });
    expect(await readdir(root)).toEqual([]);
  });
});

describe("pushing in the app", () => {
  it("shows the plan without changing anything, here or in Confluence", async () => {
    await bring();
    await changeDocs();
    await rename(join(root, "overview/plans/refunds.md"), join(root, "overview/refunds.md"));
    const pages = structuredClone([...fake.pages]);
    // The history is left out: the open app may still be noting the edits above.
    const listed = async () => (await readdir(root, { recursive: true })).filter((path) => !path.startsWith(join(".galley", "history"))).sort();
    const files = await listed();
    const first = await plan();
    expect(names(first.steps)).toEqual(["create Fees", "move Refunds", "update Refunds", "delete Old notes"]);
    expect(writes()).toBe(0);
    expect([...fake.pages]).toEqual(pages);
    expect(await listed()).toEqual(files);
    expect(await plan()).toEqual(first);
  });

  it("makes exactly the changes in the plan once it is approved", async () => {
    await bring();
    await changeDocs();
    const { approval, steps } = await plan();
    expect(names(steps)).toEqual(["create Fees", "update Refunds", "delete Old notes"]);
    expect(await apply(approval)).toEqual({ status: 200, body: { done: steps, failed: null } });
    expect(byTitle("Fees")?.parentId).toBe("201");
    expect(JSON.stringify(fake.pages.get("202")?.body)).toContain("better refund text");
    expect([...fake.pages.values()].map(({ title }) => title).sort()).toEqual(["Fees", "Overview", "Plans", "Refunds"]);
    expect([fake.pages.get("200")?.version, fake.pages.get("201")?.version]).toEqual([3, 3]);
    expect((await plan()).steps).toEqual([]);
  });

  it.each([
    ["a doc here", () => put("overview/late.md", "# Late\n\ntext\n")],
    ["a page in Confluence", () => void (fake.pages.get("202")!.version = 4)],
  ])("refuses an approval when %s changed after the plan, and writes nothing", async (_what, change) => {
    await bring();
    await changeDocs();
    const { approval } = await plan();
    await change();
    expect(await apply(approval)).toMatchObject({ status: 409, body: { code: "plan-changed" } });
    expect(writes()).toBe(0);
    expect(fake.pages.has("204")).toBe(true);
  });

  it("does not repeat a push that is approved a second time", async () => {
    await bring();
    await changeDocs();
    const { approval } = await plan();
    await apply(approval);
    const before = writes();
    expect(await apply(approval)).toMatchObject({ status: 409, body: { code: "plan-changed" } });
    expect(writes()).toBe(before);
  });

  it("says which step stopped it, and leaves the pages it would delete", async () => {
    await bring();
    await changeDocs();
    const { approval } = await plan();
    fake.failures.set("/wiki/api/v2/pages", 403); // Only creating a page uses this address.
    const { status, body } = await apply(approval);
    expect(status).toBe(200);
    expect(body).toMatchObject({ done: [], failed: { action: "create", title: "Fees", reason: expect.stringContaining("not allowed") } });
    expect(fake.pages.has("204")).toBe(true);
  });

  it("asks for a space when no doc has a page yet, and uses the one that was picked", async () => {
    await put("first.md", "# First\n\ntext\n");
    expect(await ask("GET", "/api/confluence/push")).toMatchObject({ status: 409, body: { code: "needs-space" } });
    const { approval, steps } = await plan("7");
    expect(names(steps)).toEqual(["create First"]);
    expect((await apply(approval, { spaceId: "7" })).body.failed).toBeNull();
    expect(byTitle("First")?.spaceId).toBe("7");
  });

  it("puts each doc's pictures on its own page", async () => {
    await bring();
    await put("overview/small.md", `# Small\n\n${DIAGRAM}`);
    await put("overview/large.md", `# Large\n\n${DIAGRAM}`);
    const { approval } = await plan();
    const pictures = { "overview/large.md": { 1: png(400) }, "overview/small.md": { 1: png(200) } };
    expect((await apply(approval, { pictures })).body.failed).toBeNull();
    // Diagrams are drawn at twice the size they get on the page.
    for (const [title, width] of [["Small", 100], ["Large", 200]] as const) {
      const page = byTitle(title);
      expect(fake.attachments.get(page?.id ?? "")).toEqual(["diagram-1.png"]);
      expect(JSON.stringify(page?.body)).toContain(`"width":${width},"height":50`);
    }
    expect(fake.attachments.size).toBe(2);
  });

  it.each([
    ["not an object", "x"],
    ["not grouped by doc", { 1: png(10) }],
    ["empty for a doc", { "overview/plans/fees.md": null }],
    ["not a PNG", { "overview/plans/fees.md": { 1: Buffer.from("<svg/>").toString("base64") } }],
    ["not text", { "overview/plans/fees.md": { 1: 5 } }],
  ])("refuses pictures that are %s, and writes nothing", async (_what, pictures) => {
    await bring();
    await changeDocs();
    const { approval } = await plan();
    expect((await apply(approval, { pictures })).status).toBe(400);
    expect(writes()).toBe(0);
  });

  it("says so when a diagram did not reach the page", async () => {
    await bring();
    await edit("overview/old-notes.md", "old text", `old text\n\n${DIAGRAM}`);
    const { approval } = await plan();
    const { body } = await apply(approval); // No pictures: the app leaves out a diagram it could not draw.
    expect(JSON.stringify(body)).toMatch(/not uploaded|could not be drawn/);
  });

  it("needs an approval", async () => {
    await bring();
    await changeDocs();
    expect((await ask("POST", "/api/confluence/push", { pictures: {} })).status).toBe(400);
    expect(writes()).toBe(0);
  });
});

it.each([
  ["POST", "/api/confluence/import", { page: null }],
  ["GET", "/api/confluence/push", undefined],
  ["POST", "/api/confluence/push", { approval: "x", pictures: {} }],
] as const)("asks to connect first: %s %s", async (method, path, body) => {
  login.load.mockResolvedValue(null);
  expect(await ask(method, path, body)).toMatchObject({ status: 409, body: { code: "not-connected" } });
  expect(fake.requests).toEqual([]);
});

describe("on the command line", () => {
  const FLAGS = { space: undefined, apply: undefined, site: undefined, isJson: false };
  let exitCode: typeof process.exitCode;
  beforeEach(() => {
    exitCode = process.exitCode;
    process.exitCode = undefined;
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      printed += String(chunk);
      return true;
    });
  });
  afterEach(() => void (process.exitCode = exitCode));

  const bringMine = () => importPages(null, { into: root, children: true, site: undefined, isJson: true });
  async function pushJson<T>(flags: Partial<typeof FLAGS> | { apply: string } = {}): Promise<T> {
    printed = "";
    await push(root, { ...FLAGS, ...flags, isJson: true });
    return JSON.parse(printed) as T;
  }

  /** Runs the real command, in this process. Only for arguments that are refused before anyone logs in. */
  async function refused(...args: string[]): Promise<unknown> {
    login.load.mockRejectedValue(new Error("The command went on to log in."));
    const argv = process.argv;
    process.argv = ["node", "galley", ...args, "--json"];
    try {
      const command = `../src/cli/main.js?${encodeURIComponent(args.join(" "))}`; // The query makes it run again.
      await import(/* @vite-ignore */ command);
      await vi.waitFor(() => expect(process.exitCode).toBe(1), 10_000);
    } finally {
      process.argv = argv;
    }
    expect(login.load).not.toHaveBeenCalled();
    return JSON.parse(printed);
  }

  it.each([
    ["neither a link nor --mine", ["import"]],
    ["both a link and --mine", ["import", "123", "--mine"]],
    ["--apply without an approval", ["push", "--apply"]],
  ])("refuses %s", async (_what, args) => {
    expect(await refused(...args)).toMatchObject({ error: { code: "usage" } });
  });

  it("imports the personal space when no page is given", async () => {
    await importPages(null, { into: root, children: true, site: undefined, isJson: false });
    expect(printed).toContain("created   overview/plans/refunds.md");
    expect(printed).toContain("4 pages in ");
  });

  it("shows the plan and how to approve it, and changes nothing", async () => {
    await bringMine();
    await changeDocs();
    const { approval } = await pushJson<PushPlan>();
    printed = "";
    await push(root, FLAGS);
    expect(printed).toMatch(/create +Fees[^]*update +Refunds[^]*delete +Old notes[^]*Nothing has changed yet/);
    expect(printed).toContain(`galley push ${root} --apply ${approval}`);
    expect(writes()).toBe(0);
    expect(process.exitCode).toBeUndefined();
  });

  it("makes exactly the approved changes", async () => {
    await bringMine();
    await changeDocs();
    const { approval, steps } = await pushJson<PushPlan>();
    expect(await pushJson<PushResult>({ apply: approval })).toEqual({ done: steps, failed: null });
    expect(fake.pages.has("204")).toBe(false);
    expect(process.exitCode).toBeUndefined();
    printed = "";
    await push(root, FLAGS);
    expect(printed).toBe("Confluence already matches this folder.\n");
  });

  it("refuses an old approval, and writes nothing", async () => {
    await bringMine();
    await changeDocs();
    const { approval } = await pushJson<PushPlan>();
    await put("overview/late.md", "# Late\n");
    await expect(push(root, { ...FLAGS, apply: approval })).rejects.toMatchObject({ code: "plan-changed" });
    expect(writes()).toBe(0);
  });

  it.each([true, false])("exits with 1 when a change fails (as JSON: %s)", async (isJson) => {
    await bringMine();
    await changeDocs();
    const { approval } = await pushJson<PushPlan>();
    fake.failures.set("/wiki/api/v2/pages", 403);
    printed = "";
    await push(root, { ...FLAGS, apply: approval, isJson });
    expect(process.exitCode).toBe(1);
    if (isJson) expect(JSON.parse(printed)).toMatchObject({ done: [], failed: { title: "Fees" } });
    else expect(printed).toMatch(/Stopped at "Fees": .*not allowed[^]*0 changes made/);
    expect(fake.pages.has("204")).toBe(true);
  });

  it("asks to connect first", async () => {
    login.load.mockResolvedValue(null);
    await expect(push(root, FLAGS)).rejects.toMatchObject({ code: "not-connected" });
    await expect(bringMine()).rejects.toMatchObject({ code: "not-connected" });
    expect(fake.requests).toEqual([]);
  });

  it("prints a command that keeps the space that was picked", async () => {
    await put("first.md", "# First\n\ntext\n");
    await push(root, { ...FLAGS, space: "7" });
    expect(printed).toMatch(/galley push .*--space 7/);
  });
});
