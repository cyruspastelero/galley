import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { connect, disconnect, importPages, publish, push } from "../src/cli/confluence.js";
import { replace } from "../src/cli/replace.js";
import { sync } from "../src/cli/sync.js";
import { htmlToAdf } from "../src/confluence/adf.js";
import { ConfluenceClient } from "../src/confluence/client.js";
import { configFolder } from "../src/confluence/config-folder.js";
import { forgetCredentials, listAccounts, loadCredentials, saveCredentials } from "../src/confluence/settings.js";
import { startFakeConfluence } from "./fake-confluence.js";
import { connectAs, type Kit, openKit, SITE } from "./mirror-kit.js";

const tokens = vi.hoisted(() => new Map<string, string>());
vi.mock("../src/confluence/keychain.js", () => {
  const name = ({ site, email }: { site: string; email: string }): string => `${email}@${site}`;
  return {
    readToken: (account: never) => Promise.resolve(tokens.get(name(account)) ?? null),
    saveToken: (account: never, token: string) => Promise.resolve(!!tokens.set(name(account), token)),
    deleteToken: (account: never) => Promise.resolve(tokens.delete(name(account)) || true),
  };
});

const OTHER = "globex.atlassian.net";
const home = { site: SITE, email: "sam@example.com", token: "home-token" };
const work = { site: OTHER, email: "sam@example.org", token: "work-token" };
const file = join(configFolder(), "confluence.json");
const platform = process.platform;
const signature = ({ email, token }: typeof home): string => `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}`;

beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);
beforeEach(() => {
  Object.defineProperty(process, "platform", { value: "darwin" });
  tokens.clear();
});
afterEach(async () => {
  Object.defineProperty(process, "platform", { value: platform });
  await rm(file, { force: true });
});

describe("accounts", () => {
  beforeEach(() => connectAs(""));
  afterEach(() => void vi.unstubAllEnvs());

  it("keeps the first site connected when a second one is added", async () => {
    await saveCredentials(home);
    await saveCredentials(work);
    expect(await loadCredentials(SITE)).toEqual(home);
    expect(await loadCredentials(OTHER)).toEqual(work);
    expect((await listAccounts()).map(({ site }) => site)).toEqual([OTHER, SITE]);
    expect(await readFile(file, "utf8")).not.toContain("token");
  });

  it("goes on with the file of an earlier version, and with its account when another is added", async () => {
    await mkdir(configFolder(), { recursive: true });
    await writeFile(file, JSON.stringify({ site: SITE, email: home.email }));
    tokens.set(`${home.email}@${SITE}`, home.token);
    expect(await loadCredentials(SITE)).toEqual(home);
    await saveCredentials(work);
    expect(await loadCredentials(SITE)).toEqual(home);
  });

  it("replaces the account of a site that is connected again, and deletes its old token", async () => {
    await saveCredentials(home);
    await saveCredentials(work);
    await saveCredentials({ ...home, email: "new@example.com" });
    expect([...tokens.keys()].sort()).toEqual([`new@example.com@${SITE}`, `${work.email}@${OTHER}`]);
    expect(await listAccounts()).toHaveLength(2);
  });

  it("disconnects only the site that was named, and never guesses", async () => {
    await saveCredentials(home);
    await saveCredentials(work);
    await expect(forgetCredentials(null)).rejects.toThrow(`${OTHER} and ${SITE}`);
    expect(await forgetCredentials(SITE)).toEqual({ site: SITE, email: home.email });
    expect([...tokens.values()]).toEqual([work.token]);
    expect(await forgetCredentials(SITE)).toBeNull();
    expect(await forgetCredentials(null)).toMatchObject({ site: OTHER });
    expect(await listAccounts()).toEqual([]);
  });

  it("uses only the account from the environment when there is one", async () => {
    await saveCredentials(home);
    connectAs(OTHER);
    expect((await listAccounts()).map(({ site }) => site)).toEqual([OTHER]);
    expect(await loadCredentials(SITE)).toBeNull();
  });
});

describe("with two sites connected", () => {
  let kit: Kit;
  let other: Awaited<ReturnType<typeof startFakeConfluence>>;
  let printed: string;
  const FLAGS = { space: undefined, parent: undefined, page: undefined, overwrite: undefined, site: undefined, isJson: true };
  const at = (path = ""): string => join(kit.root, path);
  const page = (id: string, title: string, spaceId: string) => ({ id, title, spaceId, version: 3, body: { type: "doc" as const, version: 1 as const, content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }] } });

  beforeEach(async () => {
    kit = await openKit();
    connectAs("");
    other = await startFakeConfluence();
    other.pages.set("900", page("900", "Handbook", "7"));
    vi.spyOn(ConfluenceClient, "connect").mockImplementation(async (credentials) => {
      const { url } = credentials.site === OTHER ? other : kit.fake;
      const client = new ConfluenceClient(credentials, url, url, ({ hostname }) => hostname === "localhost");
      return { client, person: await client.me() };
    });
    await saveCredentials(home);
    await saveCredentials(work);
    printed = "";
    vi.spyOn(process.stdout, "write").mockImplementation((text) => !!(printed += String(text)));
  });
  afterEach(async () => {
    // Whatever a test did, each site only ever saw its own token.
    const seen = (requests: { authorization: string }[]) => [...new Set(requests.map(({ authorization }) => authorization).filter(Boolean))];
    for (const signed of seen(kit.fake.requests)) expect(signed).toBe(signature(home));
    for (const signed of seen(other.requests)) expect(signed).toBe(signature(work));
    await other.close();
    await kit.close();
  });

  it("imports from the site in the address", async () => {
    await importPages(`https://${SITE}/wiki/spaces/7/pages/202`, { into: at(), children: true, isJson: true, site: undefined });
    await importPages(`https://${OTHER}/wiki/spaces/7/pages/900`, { into: at(), children: true, isJson: true, site: undefined });
    expect(await kit.docs()).toEqual(["handbook.md", "refunds.md"]);
    await importPages(`https://${SITE}/wiki/spaces/7/pages/202`, { into: at(), children: true, isJson: true, site: undefined });
  });

  it("publishes a doc to the site its page is on, whichever was connected last", async () => {
    await importPages(`https://${SITE}/wiki/spaces/7/pages/202`, { into: at(), children: true, isJson: true, site: undefined });
    await importPages(`https://${OTHER}/wiki/spaces/7/pages/900`, { into: at(), children: true, isJson: true, site: undefined });
    await kit.edit("refunds.md", "refund text", "mine");
    await kit.edit("handbook.md", "hello", "theirs");
    await publish(at("refunds.md"), FLAGS);
    await publish(at("handbook.md"), FLAGS);
    expect(kit.bodyOf("202")).toContain("mine");
    expect(JSON.stringify(other.pages.get("900")?.body)).toContain("theirs");
  });

  it("asks which site a new doc is for, and takes --site", async () => {
    await kit.put("new.md", "# New\n\ntext\n");
    await expect(publish(at("new.md"), { ...FLAGS, space: "7" })).rejects.toThrow(`--site`);
    await expect(push(at(), { space: "7", apply: undefined, site: undefined, isJson: true })).rejects.toThrow("--site");
    await expect(importPages(null, { into: at(), children: true, isJson: true, site: undefined })).rejects.toThrow("--site");
    expect([...kit.fake.requests, ...other.requests]).toEqual([]);
    await publish(at("new.md"), { ...FLAGS, space: "7", site: "acme" });
    expect(kit.byTitle("New")).toBeDefined();
  });

  it("syncs a copy with its own site after another one was connected", async () => {
    await expect(sync(at(), { on: false, off: false, site: undefined, isJson: true })).rejects.toThrow("--site");
    await sync(at(), { on: false, off: false, site: SITE, isJson: true });
    kit.editPage("202", "newer");
    await sync(at(), { on: false, off: false, site: undefined, isJson: true });
    expect(await kit.read("confluence/overview/plans/refunds.md")).toContain("newer");
    await expect(sync(at(), { on: false, off: false, site: OTHER, isJson: true })).rejects.toMatchObject({ code: "wrong-site" });
  });

  it("replaces a page on its own site, on the command line and in the app", async () => {
    await importPages(`https://${SITE}/wiki/spaces/7/pages/202`, { into: at(), children: true, isJson: true, site: undefined });
    await importPages(`https://${OTHER}/wiki/spaces/7/pages/900`, { into: at(), children: true, isJson: true, site: undefined });
    const flags = { apply: undefined, anyway: false, cancel: false, site: undefined, isJson: true };
    for (const [path, title] of [["refunds.md", "Refunds"], ["handbook.md", "Handbook"]] as const) {
      printed = "";
      await replace(at(path), flags);
      expect(JSON.parse(printed)).toMatchObject({ title, blocked: "" });
      expect(await kit.ask("GET", `/api/confluence/replace?path=${path}`)).toMatchObject({ status: 200, body: { title, blocked: "" } });
    }
    await expect(replace(at("refunds.md"), { ...flags, site: OTHER })).rejects.toMatchObject({ code: "wrong-site" });
  });

  it("does the same in the app", async () => {
    await forgetCredentials(OTHER);
    await kit.start();
    await saveCredentials(work);
    kit.editPage("202", "newer");
    await kit.sync();
    expect((await kit.ask("GET", "/api/confluence")).body).toMatchObject({ connected: true, site: SITE, sites: [OTHER, SITE] });
    expect((await kit.ask("POST", "/api/confluence/import", { page: `https://${OTHER}/wiki/spaces/7/pages/900` })).status).toBe(200);
    expect(await kit.docs()).toContain("handbook.md");
    expect(await kit.plan()).toMatchObject({ steps: [] });
  });

  it("disconnects the named site in the app, and the other one goes on", async () => {
    expect((await kit.ask("POST", "/api/confluence/disconnect", {})).status).toBe(400);
    expect((await kit.ask("POST", "/api/confluence/disconnect", { site: OTHER })).body).toEqual({ connected: false, removed: OTHER });
    expect((await kit.ask("GET", "/api/confluence")).body).toMatchObject({ connected: true, site: SITE });
  });

  it("says that a site is not connected instead of using another one", async () => {
    await kit.start().catch(() => undefined);
    await forgetCredentials(OTHER);
    await expect(importPages(`https://${OTHER}/wiki/spaces/7/pages/900`, { into: at(), children: true, isJson: true, site: undefined })).rejects.toMatchObject({ code: "wrong-site" });
  });

  it("lists the connected sites, and disconnects one by name", async () => {
    await connect(true);
    expect(JSON.parse(printed)).toEqual({ sites: [OTHER, SITE] });
    printed = "";
    await expect(disconnect(undefined, false)).rejects.toThrow("Say which one");
    await disconnect("acme", false);
    expect(printed).toContain(`Disconnected ${SITE}`);
    expect(printed).toContain(`Still connected: ${OTHER}`);
    await expect(disconnect(SITE, false)).rejects.toThrow("not connected");
  });
});
