import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { htmlToAdf } from "../src/confluence/adf.js";
import type { ReplacePlan, ReplaceResult } from "../src/confluence/replace.js";
import { type Kit, openKit } from "./mirror-kit.js";

/**
 * Somebody changes one thing in Confluence at the moment that Galley sends a request, for every request of a replacement.
 * The normal run gives each moment one of the changes in turn. GALLEY_EVERY_MOMENT=1 tries all of them at all moments.
 */
const isComplete = process.env["GALLEY_EVERY_MOMENT"] === "1";
const CLOSED = "205";
const WORDS = "words of somebody else";

let kit: Kit;
beforeAll(() => void htmlToAdf("<p>warm up</p>"), 60_000);
afterEach(() => kit.close());

const old = () => kit.fake.pages.get("201");
const fresh = () => [...kit.fake.pages.values()].find(({ id, title }) => !["201", CLOSED].includes(id) && title.startsWith("Plans"));
/** The doc follows its page to another place. */
const pathOf = async (): Promise<string> => (await kit.docs()).find((path) => path.endsWith("/plans.md"))!;
const planOf = async (): Promise<ReplacePlan> => (await kit.ask<ReplacePlan>("GET", `/api/confluence/replace?path=${encodeURIComponent(await pathOf())}`)).body;
/** What each try answered, for a case that fails once in a thousand. */
let answers: string[] = [];
async function apply(approval: string): Promise<ReplaceResult> {
  const { status, body } = await kit.ask<ReplaceResult & { error?: string }>("POST", "/api/confluence/replace", { path: await pathOf(), approval, pictures: {} });
  answers.push(`${status} ${body.error ?? body.failed ?? "finished"}`);
  return body;
}
const upload = (id: string, name: string): void => void kit.fake.attachments.set(id, [...new Set([...(kit.fake.attachments.get(id) ?? []), name])]);

interface Change {
  name: string;
  /** Sent back undefined when there is no new page to change yet. */
  make: () => unknown;
  /** What the reader does about it once Galley says that it cannot go on. */
  settle: () => unknown;
  /** When it closes something: at most the request that is on its way may still be sent. */
  closes?: true;
  /** The last request that could have shown it to Galley before the old page went. Later ones cannot be helped. */
  shownBy?: RegExp;
  /** The two moments that Confluence gives no way to notice: see docs/design.md. Neither has anything of the old page yet. */
  isUnnoticed?: (sentFromThen: string[]) => boolean;
  isKept?: () => boolean;
}
const set = (id: string, values: object): boolean => Boolean(kit.fake.pages.get(id) && Object.assign(kit.fake.pages.get(id)!, values));
const beside = (): void => void (fresh() && set(fresh()!.id, { parentId: old()?.parentId ?? "200" }));
/** Galley puts the new page in its place among the others right after it made it, which also takes back a move. */
let wasEmpty = false;
const CHANGES: Change[] = [
  { name: "limits who may edit the old page", closes: true, make: () => set("201", { isRestricted: true }), settle: () => set("201", { isRestricted: false }) },
  { name: "limits who may see the old page", closes: true, make: () => set("201", { isHidden: true }), settle: () => set("201", { isHidden: false }) },
  { name: "limits who may see a page above it", closes: true, make: () => set("200", { isHidden: true }), settle: () => set("200", { isHidden: false }) },
  { name: "gives the old page another classification", closes: true, make: () => old() && kit.fake.levels.set("201", "4"), settle: () => undefined },
  { name: "gives the new page another classification", closes: true, make: () => fresh() && kit.fake.levels.set(fresh()!.id, "5"), isUnnoticed: ([request = ""]) => /^PUT .*classification-level$/.test(request), settle: () => fresh() && kit.fake.levels.set(fresh()!.id, kit.fake.levels.get("201")!) },
  { name: "moves the old page into a closed place", closes: true, make: () => set("201", { parentId: CLOSED }), settle: () => (set("201", { parentId: "200" }), beside()) },
  { name: "moves the old page to another open place", closes: true, make: () => set("201", { parentId: "204" }), settle: beside },
  { name: "moves the new page into a closed place", closes: true, make: () => fresh() && set(fresh()!.id, { parentId: CLOSED }), isUnnoticed: (sent) => wasEmpty && sent.some((line) => line.endsWith("/move/after/201")), settle: beside },
  { name: "moves a page under the old one into a closed place", make: () => kit.fake.pages.get("202")!.parentId === "201" && set("202", { parentId: CLOSED }), settle: () => undefined, shownBy: /GET .*\/pages\/202$/, isKept: () => kit.fake.pages.get("202")!.parentId === CLOSED },
  { name: "adds a file", make: () => old() && (upload("201", "late.pdf"), true), settle: () => undefined, shownBy: /GET .*\/201\/attachments$/, isKept: () => kit.fake.attachments.get(fresh()!.id)!.includes("late.pdf") },
  { name: "sends a new version of a file", make: () => old() && (kit.fake.uploads.set("201/notes.pdf", { version: 2 }), kit.fake.contents.set("201/notes.pdf", "second version"), true), settle: () => kit.deletePage("201"), shownBy: /GET .*\/201\/attachments$/, isKept: () => kit.fake.uploads.get(`${fresh()!.id}/notes.pdf`)?.size === "second version".length },
  { name: "writes a comment", make: () => old() && kit.fake.comments.push({ id: "c1", on: "201", kind: "footer" }), settle: () => undefined, shownBy: /GET .*\/201\/footer-comments$/, isKept: () => false },
  { name: "adds a page under the old one", make: () => old() && (kit.addPage("209", "Late", "late", "201"), true), settle: () => undefined, shownBy: /GET .*\/201\/direct-children$/, isKept: () => kit.fake.pages.get("209")?.parentId === fresh()!.id },
  { name: "edits the old page", make: () => old() && (kit.editPage("201", WORDS), true), settle: async () => ((await planOf()).keepsOld ? kit.deletePage("201") : kit.sync()), shownBy: /GET .*\/pages\/201$/, isKept: () => kit.bodyOf(fresh()!.id).includes(WORDS) },
  { name: "edits the new page", make: () => fresh() && (kit.editPage(fresh()!.id, WORDS), true), settle: () => fresh() && old() && kit.deletePage(fresh()!.id) },
];

async function prepare(isContinuing: boolean): Promise<void> {
  kit = await openKit();
  Object.assign(kit.fake.settings, { ownFiles: true, uniqueTitles: true });
  Object.assign(old()!, { editors: ["me-1", "ai-1"] });
  kit.addPage(CLOSED, "Closed", "closed", "200");
  set(CLOSED, { isHidden: true });
  upload("201", "notes.pdf");
  kit.fake.labels.set("201", [{ prefix: "global", name: "planning" }]);
  kit.fake.properties.set("201", [{ id: "1", key: "emoji-title-published", value: "1f680", version: { number: 1 } }]);
  kit.fake.levels.set("201", "3");
  await kit.start();
  if (!isContinuing) return;
  // The new page has the doc, and the old one is still there with something new.
  kit.fake.hooks.push({ method: "PUT", path: /\/203\/move\/append/, change: () => kit.addPage("208", "Next", "next", "201") });
  expect((await apply((await planOf()).approval)).isFinished).toBe(false);
  upload("201", "next.pdf");
}

/** Makes the change when the request with this number comes in, and lists all of them. */
async function applyWith(approval: string, moment: number, change: () => unknown): Promise<{ sent: string[]; isMade: boolean; result: ReplaceResult }> {
  const sent: string[] = [];
  const { requests } = kit.fake;
  let isMade = false;
  requests.push = (request) => {
    if (sent.push(`${request.method} ${request.path}`) === moment) {
      const page = fresh();
      wasEmpty = page?.version === 1 && !kit.fake.attachments.get(page.id)?.length;
      isMade = Boolean(change());
    }
    return Array.prototype.push.call(requests, request);
  };
  const result = await apply(approval);
  Reflect.deleteProperty(requests, "push");
  return { sent, isMade, result };
}

const isWrite = (line: string): boolean => !line.startsWith("GET");
const TRASH = "DELETE /wiki/api/v2/pages/201";

/** Tries again, as a reader would, until it is done or Galley says what is in the way. */
async function goOn(): Promise<"done" | "stopped"> {
  for (let count = 0; count < 4; count += 1) {
    const plan = await planOf();
    if (plan.isContinuing === false && !plan.isNeeded) return "done";
    if (plan.blocked) {
      expect(plan.blocked.length).toBeGreaterThan(30);
      return "stopped";
    }
    expect(plan.approval, JSON.stringify(plan)).toBeTruthy();
    const { isFinished } = await apply(plan.approval);
    if (isFinished) return "done";
    if (plan.keepsOld) return "stopped";
  }
  throw new Error(`It never comes to an end: ${JSON.stringify(await planOf())}`);
}

async function check(isContinuing: boolean, moment: number, change: Change): Promise<void> {
  answers = [];
  await prepare(isContinuing);
  const { sent, isMade } = await applyWith((await planOf()).approval, moment, change.make);
  if (!isMade) return;
  const trashed = sent.indexOf(TRASH);
  const after = sent.slice(moment, trashed === -1 ? undefined : trashed + 1).filter(isWrite);
  // A request that was a write itself was on its way already.
  if (change.closes && !change.isUnnoticed?.(sent.slice(moment - 1)) && (trashed === -1 || trashed >= moment)) expect(after.length, after.join("\n")).toBeLessThanOrEqual(isWrite(sent[moment - 1]!) ? 0 : 1);
  if (change.name === "edits the new page") expect(kit.bodyOf(fresh()!.id)).toContain(WORDS);
  const wasShown = sent.slice(moment - 1, change.name.includes("under the old one into") ? sent.findIndex((line) => /\/202\/move/.test(line)) >>> 0 : trashed >>> 0).some((line) => change.shownBy?.test(line));
  if (wasShown && change.isKept && (!old() || change.name.includes("under the old one into"))) expect(change.isKept(), "lost").toBe(true);
  const isExcused = !wasShown;

  if ((await goOn()) === "stopped") {
    await change.settle();
    expect(await goOn(), JSON.stringify(await planOf())).toBe("done");
  }
  expect(old()).toBeUndefined();
  const page = fresh()!;
  expect(page.title).toBe("Plans");
  expect(kit.fake.attachments.get(page.id)).toEqual(expect.arrayContaining(isContinuing ? ["notes.pdf", "next.pdf"] : ["notes.pdf"]));
  for (const child of ["203", ...(isContinuing ? ["208"] : [])]) expect(kit.fake.pages.get(child)?.parentId).toBe(page.id);
  if (change.name === "adds a file" && !isExcused) expect(change.isKept!()).toBe(true);
  if (change.name === "moves a page under the old one into a closed place" && !isExcused) expect(change.isKept!()).toBe(true);
}

// Keep the exhaustive run in independent cases. Timing out a single huge loop can
// leave it running against the next case's server and account.
const scenarios: { label: string; change: Change | null }[] = isComplete
  ? CHANGES.map((change) => ({ label: change.name, change }))
  : [{ label: "makes a different change at each request", change: null }];

describe.each([["the first run", false], ["going on", true]] as const)("somebody works in Confluence during %s", (_, isContinuing) => {
  it.each(scenarios)("$label, and nothing closed gets open, nothing is lost, and there is a way on", { timeout: 3_600_000 }, async (scenario) => {
    await prepare(isContinuing);
    const { sent, result } = await applyWith((await planOf()).approval, 0, () => undefined);
    expect(result).toMatchObject({ isFinished: true, failed: null });
    const total = sent.findLastIndex(isWrite) + 1;
    expect(total).toBeGreaterThan(20);
    const wrong: string[] = [];
    for (let moment = 1; moment <= total; moment += 1) {
      const change = scenario.change ?? CHANGES[moment % CHANGES.length]!;
      await kit.close();
      try {
        await check(isContinuing, moment, change);
      } catch (error: unknown) {
        wrong.push(`${moment} of ${total}, before ${sent[moment - 1]}: somebody ${change.name}. Answers: ${answers.join(" | ")}. ${error instanceof Error ? error.message.slice(0, 600) : String(error)}`);
      }
    }
    expect(wrong.join("\n\n")).toBe("");
  });
});
