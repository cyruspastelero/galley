import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { surveyCommand } from "../src/cli/survey.js";
import { PageLinks } from "../src/confluence/links.js";
import { type Survey, survey } from "../src/confluence/survey.js";
import { connectAs, type Kit, openKit, SITE } from "./mirror-kit.js";

const PLANS = "confluence/overview/plans.md";
let kit: Kit;
let said: string[];
let waits: number[];
/** What happens in Confluence while Galley waits. */
let meanwhile: () => void;

beforeEach(async () => {
  kit = await openKit();
  [said, waits] = [[], []];
  meanwhile = () => kit.fake.failures.clear();
  kit.fake.names.set("bot-1", "Draft Helper").set("mara-2", "Mara Cruz");
  kit.fake.apps.add("bot-1");
  kit.fake.pages.get("201")!.editors = ["me-1", "bot-1"];
  kit.fake.pages.get("202")!.collaborators = ["bot-1", "mara-2"];
  await kit.start();
  kit.fake.requests.length = 0;
});
afterEach(() => kit.close());

const wait = async (ms: number): Promise<void> => {
  waits.push(ms);
  meanwhile();
};
const ask = (folder = kit.root): Promise<Survey> => survey(folder, new Date("2026-12-29T00:00:00Z"), { say: (line) => said.push(line), wait });
const namesOn = ({ pages }: Survey): Record<string, string[]> => Object.fromEntries(pages.flatMap(({ title, authors }) => (authors?.length ? [[title, authors]] : [])));

/** Docs that each have a page, without copying a space. */
async function addLinked(amount: number, site = SITE, first = 1000): Promise<string> {
  const folder = join(kit.root, "..", "many");
  await mkdir(folder, { recursive: true });
  const links = new PageLinks(folder);
  for (let index = 0; index < amount; index += 1) {
    const id = String(first + index);
    kit.addPage(id, `Page ${id}`, "text");
    await writeFile(join(folder, `p${id}.md`), `# Page ${id}\n`);
    await links.set(`p${id}.md`, { site, pageId: id, spaceId: "7", version: 3, url: `https://${site}/wiki/spaces/ENG/pages/${id}`, hash: "" });
  }
  return folder;
}

describe("asking Confluence who is listed on the pages", () => {
  it("names everybody but the reader, and counts the pages of each, with the apps marked", async () => {
    const found = await ask();
    expect(namesOn(found)).toEqual({ Plans: ["Draft Helper"], Refunds: ["Draft Helper", "Mara Cruz"] });
    expect(found.counts.authors).toBe(2);
    expect(found.pages.find(({ title }) => title === "Payouts")).toMatchObject({ authors: [], needs: expect.not.arrayContaining(["authors"]) });
    expect(found.authors).toEqual({ asked: 5, people: [{ name: "Draft Helper", isApp: true, pages: 2 }, { name: "Mara Cruz", isApp: false, pages: 1 }], unread: [] });
  });

  it("only reads, and asks nothing at all without the option", async () => {
    await ask();
    expect(kit.fake.requests.length).toBeGreaterThan(0);
    expect(kit.fake.requests.every(({ method }) => method === "GET")).toBe(true);
    kit.fake.requests.length = 0;
    const plain = await survey(kit.root);
    expect(kit.fake.requests).toEqual([]);
    expect(plain).not.toHaveProperty("authors");
    expect(plain.pages[0]).not.toHaveProperty("authors");
  });

  it("counts somebody whose name is hidden or cannot be read", async () => {
    kit.fake.names.delete("mara-2");
    expect(namesOn(await ask())["Refunds"]).toEqual(["Draft Helper", "Somebody whose name is hidden"]);
    kit.fake.failures.set("/wiki/rest/api/user", 500);
    expect(namesOn(await ask())["Plans"]).toEqual(["Somebody whose name could not be read"]);
  });

  it("goes on after a page that cannot be read, and says which one and why", async () => {
    kit.fake.failures.set("/wiki/api/v2/pages/201", 404).set("/wiki/api/v2/pages/203/versions", 500);
    const found = await ask();
    expect(namesOn(found)).toEqual({ Refunds: ["Draft Helper", "Mara Cruz"] });
    expect(found.pages.find(({ title }) => title === "Plans")).not.toHaveProperty("authors");
    expect(found.authors!.unread).toEqual([
      { path: "overview/plans.md", reason: "Confluence could not find that, or your account cannot see it." },
      { path: "overview/plans/payouts.md", reason: "Confluence answered 500." },
    ]);
  });
});

describe("staying polite with a large space", () => {
  it.each([
    ["seconds", () => "17", 17_000, 17_000],
    ["a date", () => new Date(Date.now() + 60_000).toUTCString(), 50_000, 60_000],
  ])("waits as long as Confluence says in %s, then goes on where it was", async (_what, retryAfter, least, most) => {
    kit.fake.settings.retryAfter = retryAfter();
    kit.fake.failures.set("/wiki/api/v2/pages/201/versions", 429);
    expect(namesOn(await ask())).toMatchObject({ Plans: ["Draft Helper"] });
    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeGreaterThanOrEqual(least);
    expect(waits[0]).toBeLessThanOrEqual(most);
    expect(said.join("\n")).toMatch(/Confluence asked to wait/);
    // Only the request that was refused is sent again.
    expect(kit.fake.requests.filter(({ path }) => path === "/wiki/api/v2/pages/201")).toHaveLength(1);
  });

  it("waits longer each time when Confluence does not say how long", async () => {
    // By rounds, not by refusals: several requests can be refused together, and then wait equally long.
    meanwhile = () => void (new Set(waits).size === 3 && kit.fake.failures.clear());
    for (const id of ["200", "201", "202", "203", "204"]) kit.fake.failures.set(`/wiki/api/v2/pages/${id}`, 429);
    expect((await ask()).authors!.unread).toEqual([]);
    const lengths = [...new Set(waits)];
    expect(lengths).toHaveLength(3);
    expect(lengths).toEqual([...lengths].sort((a, b) => a - b));
  });

  it("comes to an end when Confluence keeps refusing", async () => {
    meanwhile = () => undefined;
    for (const id of ["200", "201", "202", "203", "204"]) kit.fake.failures.set(`/wiki/api/v2/pages/${id}`, 429);
    expect((await ask()).authors!.unread).toHaveLength(5);
    expect(kit.fake.requests.length).toBeLessThan(50);
  });

  it("waits when Confluence is busy at the very start", async () => {
    kit.fake.failures.set("/wiki/rest/api/user/current", 429);
    expect((await ask()).authors!.asked).toBe(5);
    expect(waits).toHaveLength(1);
  });

  it("stops asking when the wait is too long, and reports the pages it did not reach", async () => {
    const folder = await addLinked(40);
    kit.fake.settings.retryAfter = "7200";
    kit.fake.failures.set("/wiki/api/v2/pages/1000", 429);
    const { authors } = await ask(folder);
    expect(waits).toEqual([]);
    expect(authors!.unread.length).toBeGreaterThan(30);
    expect(authors!.unread[0]!.reason).toContain("limiting requests");
    expect(kit.fake.requests.length).toBeLessThan(20);
  });

  it("does not wait for hundreds of pages when Confluence stops answering", async () => {
    const folder = await addLinked(60);
    for (let id = 1000; id < 1060; id += 1) kit.fake.failures.set(`/wiki/api/v2/pages/${id}`, 0);
    expect((await ask(folder)).authors!.unread).toHaveLength(60);
    expect(kit.fake.requests.length).toBeLessThan(30);
  });

  it("finishes 600 pages a few at a time, asks for each name once, and says how far it is", async () => {
    const folder = await addLinked(600);
    for (let id = 1000; id < 1600; id += 1) kit.fake.pages.get(String(id))!.editors = ["me-1", "bot-1"];
    let [open, most] = [0, 0];
    const send = globalThis.fetch;
    vi.stubGlobal("fetch", async (...sent: Parameters<typeof fetch>) => {
      most = Math.max(most, (open += 1));
      return send(...sent).finally(() => (open -= 1));
    });
    expect((await ask(folder)).authors).toEqual({ asked: 600, people: [{ name: "Draft Helper", isApp: true, pages: 600 }], unread: [] });
    expect(most).toBeLessThanOrEqual(6);
    expect(kit.fake.requests.filter(({ path }) => path === "/wiki/rest/api/user")).toHaveLength(1);
    expect(said.some((line) => /\b300 of 600\b/.test(line))).toBe(true);
    expect(said.length).toBeLessThan(30);
  }, 60_000);
});

describe("the account it asks with", () => {
  it("reports the pages of a site that is not connected, and never asks another site for them", async () => {
    await addLinked(2);
    const folder = await addLinked(1, "globex.atlassian.net", 3000);
    const { authors } = await ask(folder);
    expect(authors).toMatchObject({ asked: 3, unread: [{ path: "p3000.md", reason: expect.stringContaining("globex.atlassian.net") }] });
    expect(kit.fake.requests.some(({ path }) => path.includes("3000"))).toBe(false);
  });

  it("stops with the reason when no site can be asked", async () => {
    connectAs("");
    await expect(ask()).rejects.toMatchObject({ code: "not-connected" });
  });

  it("needs no account when no doc has a page", async () => {
    connectAs("");
    const folder = join(kit.root, "..", "plain");
    await mkdir(folder);
    await writeFile(join(folder, "a.md"), "# A\n");
    expect((await ask(folder)).authors).toEqual({ asked: 0, people: [], unread: [] });
  });
});

describe("galley survey --authors", () => {
  const run = async (isJson: boolean, folder = kit.root): Promise<{ out: string; progress: string }> => {
    const [out, progress] = [[] as string[], [] as string[]];
    const spies = [vi.spyOn(process.stdout, "write").mockImplementation((text) => !!out.push(String(text))), vi.spyOn(process.stderr, "write").mockImplementation((text) => !!progress.push(String(text)))];
    try {
      await surveyCommand(folder, isJson, true);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    return { out: out.join(""), progress: progress.join("") };
  };

  it("prints the names, the pages of each and the way to take them off", async () => {
    kit.fake.failures.set("/wiki/api/v2/pages/203", 404);
    const { out, progress } = await run(false);
    expect(out).toMatch(/plans\.md {2}.*listed: Draft Helper \(app\)/);
    expect(out).toContain("Listed on the pages besides you\n  Draft Helper (app)  2 pages\n  Mara Cruz  1 page\n");
    expect(out).toContain("Could not ask who is listed\n  overview/plans/payouts.md  Confluence could not find that");
    expect(out).toContain("galley replace");
    expect(progress).toContain("5 pages");
  });

  it("does not say that nobody is listed when it read no page", async () => {
    const folder = join(kit.root, "..", "plain");
    await mkdir(folder);
    await writeFile(join(folder, "a.md"), "# A\n");
    expect((await run(false, folder)).out).toContain("None of these docs has a page in Confluence");
    for (const id of ["200", "201", "202", "203", "204"]) kit.fake.failures.set(`/wiki/api/v2/pages/${id}`, 404);
    expect((await run(false)).out).not.toContain("Nobody else");
  });

  it("keeps the progress out of the JSON", async () => {
    const { out, progress } = await run(true);
    expect((JSON.parse(out) as Survey).authors!.people).toHaveLength(2);
    expect(progress).not.toBe("");
  });
});
