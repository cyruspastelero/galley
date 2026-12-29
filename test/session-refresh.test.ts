import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Credentials } from "../src/confluence/client.js";
import { PageLinks } from "../src/confluence/links.js";
import { type Account, loadCredentials, saveCredentials } from "../src/confluence/settings.js";
import { connectAs, type Kit, openKit, SITE } from "./mirror-kit.js";

const keychain = vi.hoisted(() => ({ saved: new Map<string, string>(), reads: 0 }));
vi.mock("../src/confluence/keychain.js", () => ({
  readToken: async ({ email }: Account) => {
    keychain.reads++;
    return keychain.saved.get(email) ?? null;
  },
  saveToken: async ({ email }: Account, value: string) => !!keychain.saved.set(email, value),
  deleteToken: async ({ email }: Account) => {
    keychain.saved.delete(email);
    return true;
  },
}));

const platform = process.platform;
let kit: Kit;
let first: Credentials;

beforeEach(async () => {
  kit = await openKit();
  first = (await loadCredentials(SITE))!;
  connectAs("");
  Object.defineProperty(process, "platform", { value: "darwin" });
  keychain.reads = 0;
  await saveCredentials(first);
  expect((await kit.ask("GET", "/api/confluence")).status).toBe(200);
});

afterEach(async () => {
  Object.defineProperty(process, "platform", { value: platform });
  keychain.saved.clear();
  await kit.close();
});

it("uses the account reconnected on the same site in another window before importing a page", async () => {
  kit.fake.settings.accountId = "new-account";
  await saveCredentials({ ...first, email: "next-" + first.email });
  expect((await kit.ask("POST", "/api/confluence/import", { page: "202" })).status).toBe(200);
  const links = await new PageLinks(kit.root, "sources").all();
  expect(links["refunds.md"]?.source?.accountId).toBe("new-account");
});

it("picks up a rotated token for the same login while the previous token is still accepted", async () => {
  const previous = kit.fake.requests.at(-1)!.authorization;
  await saveCredentials({ ...first, token: randomUUID() });
  expect((await kit.ask("GET", "/api/confluence/spaces")).status).toBe(200);
  const current = kit.fake.requests.at(-1)!.authorization;
  expect(!!current && current !== previous).toBe(true);
  expect(keychain.reads).toBe(2);
});

it("stops using a cached login when the Keychain no longer has it", async () => {
  const before = kit.fake.requests.length;
  keychain.saved.clear();
  expect((await kit.ask("GET", "/api/confluence/spaces")).body.code).toBe("not-connected");
  expect(kit.fake.requests.length).toBe(before);
});

it("leaves the Keychain alone for local site choices and reuses a verified unchanged session", async () => {
  expect((await kit.ask("GET", "/api/confluence/sites")).status).toBe(200);
  expect(keychain.reads).toBe(1);
  expect((await kit.ask("GET", "/api/confluence/spaces")).status).toBe(200);
  expect(kit.fake.requests.filter(({ path }) => path === "/wiki/rest/api/user/current").length).toBe(1);
  expect(keychain.reads).toBe(2);
});
