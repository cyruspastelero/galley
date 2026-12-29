import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { connect, disconnect, importPages, publish, push } from "../src/cli/confluence.js";
import { replace } from "../src/cli/replace.js";
import { sync } from "../src/cli/sync.js";
import { htmlToAdf } from "../src/confluence/adf.js";
import { ConfluenceClient } from "../src/confluence/client.js";
import { configFolder } from "../src/confluence/config-folder.js";
import type { PushPlan } from "../src/confluence/push.js";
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

  it("names the docs of the other site that a push leaves out", async () => {
    await importPages(`https://${SITE}/wiki/spaces/7/pages/202`, { into: at(), children: true, isJson: true, site: undefined });
    await importPages(`https://${OTHER}/wiki/spaces/7/pages/900`, { into: at(), children: true, isJson: true, site: undefined });
    printed = "";
    await push(at(), { space: "7", apply: undefined, site: SITE, isJson: false });
    expect(printed).toContain(`${SITE} already matches this folder.`);
    expect(printed).toContain(`left out Handbook  (handbook.md): it belongs to ${OTHER}`);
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
      const { body: { source } } = await kit.ask<{ source: { key: string } }>("GET", `/api/confluence/page?path=${path}`);
      const plan = await kit.ask("GET", `/api/confluence/original/replace?path=${path}&sourceKey=${source.key}`);
      expect(plan).toMatchObject({ status: 200, body: { title, blocked: "" } });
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

  describe("the app never picks one of them by itself", () => {
    const needsSite = { status: 409, body: { code: "needs-site", sites: [OTHER, SITE] } };
    const both = async (): Promise<void> => {
      await importPages(`https://${SITE}/wiki/spaces/7/pages/202`, { into: at(), children: true, isJson: true, site: undefined });
      await importPages(`https://${OTHER}/wiki/spaces/7/pages/900`, { into: at(), children: true, isJson: true, site: undefined });
    };
    const publishBody = async (path: string) => ({ path, baseHash: (await kit.ask<{ hash: string }>("GET", `/api/doc?path=${path}`)).body.hash, spaceId: "7", parentId: "", pictures: {} });
    const planFor = async (site: string) => (await kit.ask<PushPlan>("GET", `/api/confluence/push?space=7&site=${site}`)).body;

    it("asks which site before anything is planned, copied or written, and asks Confluence nothing", async () => {
      await kit.put("new.md", "# New\n\ntext\n");
      expect(await kit.ask("POST", "/api/confluence/publish", await publishBody("new.md"))).toMatchObject(needsSite);
      expect(await kit.ask("GET", "/api/confluence/push")).toMatchObject(needsSite);
      expect(await kit.ask("POST", "/api/confluence/push", { approval: "any", pictures: {} })).toMatchObject(needsSite);
      expect(await kit.ask("POST", "/api/confluence/import", { page: null })).toMatchObject(needsSite);
      expect(await kit.ask("POST", "/api/mirror/start", {})).toMatchObject(needsSite);
      expect(await kit.ask("GET", "/api/confluence/spaces")).toMatchObject(needsSite);
      expect(await kit.ask("GET", "/api/confluence/pages?space=7")).toMatchObject(needsSite);
      expect((await kit.ask("GET", "/api/confluence")).body).toEqual({ connected: false, needsSite: true, sites: [OTHER, SITE] });
      expect([...kit.fake.requests, ...other.requests]).toEqual([]);
    });

    it("says which sites there are and which one the docs belong to, without asking Confluence", async () => {
      await kit.put("new.md", "# New\n\ntext\n");
      expect((await kit.ask("GET", "/api/confluence/sites")).body).toEqual({ sites: [OTHER, SITE], site: null, isFixed: false });
      expect([...kit.fake.requests, ...other.requests]).toEqual([]);
      await importPages(`https://${SITE}/wiki/spaces/7/pages/202`, { into: at(), children: true, isJson: true, site: undefined });
      expect((await kit.ask("GET", "/api/confluence/sites?path=new.md")).body).toEqual({ sites: [OTHER, SITE], site: SITE, isFixed: false });
      expect((await kit.ask("GET", "/api/confluence/sites?path=refunds.md")).body).toEqual({ sites: [OTHER, SITE], site: SITE, isFixed: true });
    });

    it("publishes a new doc only where the reader said", async () => {
      await kit.put("new.md", "# New\n\ntext\n");
      expect(await kit.ask("POST", "/api/confluence/publish", { ...(await publishBody("new.md")), site: SITE })).toMatchObject({ status: 200 });
      expect(kit.byTitle("New")).toBeDefined();
      expect(other.requests).toEqual([]);
    });

    it("keeps a doc on the site of its page, whatever was chosen", async () => {
      await both();
      const before = JSON.stringify([...other.pages]);
      expect(await kit.ask("POST", "/api/confluence/publish", { ...(await publishBody("refunds.md")), site: OTHER })).toMatchObject({ status: 409, body: { code: "wrong-site" } });
      expect(JSON.stringify([...other.pages])).toBe(before);
    });

    it("copies the personal space of the chosen site", async () => {
      other.homes.set("7", "900");
      expect(await kit.ask("POST", "/api/confluence/import", { page: null, site: OTHER })).toMatchObject({ status: 200, body: { pages: [{ title: "Handbook" }] } });
      expect(kit.fake.requests).toEqual([]);
    });

    it("starts a copy of the chosen site, which then stays with it", async () => {
      expect(await kit.ask("POST", "/api/mirror/start", { site: SITE })).toMatchObject({ status: 200, body: { mirror: { site: SITE } } });
      expect(other.requests).toEqual([]);
      expect((await kit.ask("GET", "/api/confluence/sites")).body).toEqual({ sites: [OTHER, SITE], site: SITE, isFixed: true });
      expect(await kit.ask("GET", `/api/confluence/push?site=${OTHER}`)).toMatchObject({ status: 409, body: { code: "wrong-site" } });
      expect(await kit.plan()).toMatchObject({ site: SITE, steps: [], leftOut: [] });
    });

    it("pushes a mixed folder to one site, and says which docs it leaves out", async () => {
      await both();
      await kit.edit("refunds.md", "refund text", "mine");
      await kit.edit("handbook.md", "hello", "theirs");
      await kit.put("handbook/new.md", "# New\n\nfor the handbook\n");
      expect(await kit.ask("GET", "/api/confluence/push?space=7")).toMatchObject(needsSite);
      const plan = await planFor(SITE);
      expect(plan.site).toBe(SITE);
      expect(plan.steps.map(({ action, path }) => `${action} ${path}`)).toEqual(["update refunds.md"]);
      expect(plan.leftOut).toEqual([
        { path: "handbook.md", title: "Handbook", site: OTHER },
        { path: "handbook/new.md", title: "New", site: OTHER },
      ]);
      const result = await kit.ask("POST", "/api/confluence/push", { approval: plan.approval, pictures: {}, spaceId: "7", site: SITE });
      expect(result).toMatchObject({ status: 200, body: { failed: null, done: [{ path: "refunds.md" }] } });
      expect(kit.byTitle("New")).toBeUndefined();
      expect(JSON.stringify(other.pages.get("900")?.body)).not.toContain("theirs");
    });

    it("does not put a doc on the other site after its file was moved by hand", async () => {
      await both();
      await rename(at("handbook.md"), at("our-handbook.md"));
      const plan = await planFor(SITE);
      expect(plan.steps).toEqual([]);
      expect(plan.leftOut).toEqual([{ path: "our-handbook.md", title: "Handbook", site: OTHER }]);
    });

    it("does not take a yes for one site as a yes for the other", async () => {
      await kit.put("new.md", "# New\n\ntext\n");
      kit.fake.homes.set("7", "200");
      other.homes.set("7", "200");
      other.pages.set("200", page("200", "Overview", "7"));
      const [here, there] = [await planFor(SITE), await planFor(OTHER)];
      expect(here.steps).toEqual(there.steps);
      expect(here.approval).not.toBe(there.approval);
      expect(await kit.ask("POST", "/api/confluence/push", { approval: here.approval, pictures: {}, spaceId: "7", site: OTHER })).toMatchObject({ status: 409, body: { code: "plan-changed" } });
      const body = await publishBody("new.md");
      kit.addPage("300", "New", "already here");
      other.pages.set("300", { ...page("300", "New", "7") });
      const asked = await kit.ask<{ approval: string }>("POST", "/api/confluence/publish", { ...body, site: SITE });
      expect(asked.body.code).toBe("page-exists");
      expect(await kit.ask("POST", "/api/confluence/publish", { ...body, site: OTHER, overwrite: asked.body.approval })).toMatchObject({ status: 409, body: { code: "page-exists" } });
    });

    it("names the site a doc needs when that one is not connected, and says which site a parent page is on", async () => {
      await both();
      await kit.put("handbook/new.md", "# New\n\ntext\n");
      expect((await kit.ask("GET", "/api/confluence/page?path=handbook/new.md")).body).toMatchObject({ suggestedParent: { pageId: "900", site: OTHER } });
      await forgetCredentials(OTHER);
      expect((await kit.ask("GET", "/api/confluence?path=handbook.md")).body).toEqual({ connected: false, wanted: OTHER, sites: [SITE] });
    });

    it("does not offer a choice for a doc without a page to replace", async () => {
      await kit.put("new.md", "# New\n\ntext\n");
      expect(await kit.ask("GET", "/api/confluence/replace?path=new.md")).toMatchObject({ status: 409, body: { code: "new-page" } });
    });

    it("goes on by itself when only one is connected", async () => {
      await forgetCredentials(OTHER);
      await kit.put("new.md", "# New\n\ntext\n");
      expect(await kit.ask("POST", "/api/confluence/publish", await publishBody("new.md"))).toMatchObject({ status: 200 });
    });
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
