// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { afterEach, beforeEach, expect, vi } from "vitest";
import { confluence } from "./confluence";
import type { ReplaceScene } from "./mockReplace";
import { button, openActions, test, transport, waitFor } from "./testDesk";

vi.mock("./images", async (load) => ({ ...(await load<typeof import("./images")>()), preparePictures: async () => ({ pictures: { 0: "AAAA" }, skipped: [] }) }));

const ITEM = "Replace with a fresh page…";
const REPLACE = "Replace the page";
const box = () => document.querySelector("dialog");
const text = () => box()?.textContent ?? "";
const buttons = () => [...document.querySelectorAll("dialog button")].map((one) => one.textContent || one.ariaLabel);
const settle = (time = 650) => new Promise((done) => setTimeout(done, time));
const sent: Record<string, unknown>[] = [];
const scene = (name: ReplaceScene) => transport("/__mock/scene?name=" + name);
const click = (label: string, detail = 1) => button(label).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail }));

async function go(path: string, title: string) {
  location.hash = "#/" + path;
  await waitFor(() => expect(document.querySelector("article h1")?.textContent).toBe(title));
}
async function reviewReplacement() {
  (await waitFor(() => button("Review replacement"))).click();
}
async function open(name: ReplaceScene) {
  await scene(name);
  await go("Engineering.md", "Engineering");
  await waitFor(() => button("Update page"));
  button("Document menu").click();
  (await waitFor(() => button(ITEM))).click();
  await waitFor(() => expect(box()).toBeTruthy());
  if (name !== "replace-only-you" && name !== "replace-blocked") {
    await waitFor(() => expect(box()?.querySelector(".page-comparison, [role=alert]")).toBeTruthy());
    if (box()?.querySelector(".page-comparison")) await reviewReplacement();
  }
}
/** The reader has had time to read. */
async function confirm(label = REPLACE) {
  await waitFor(() => button(label));
  await settle();
  click(label);
}

beforeEach(async () => {
  sent.length = 0;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (/confluence\/replace(\/cancel)?$/.test(url) && init?.method === "POST") sent.push(JSON.parse(String(init.body)));
    return transport(url, init);
  });
  await confluence.connect("example.atlassian.net", "reader@example.test", "mock-only-value");
});
afterEach(async () => {
  await scene("replace-names");
  if (box()) button("Close").click();
  await waitFor(() => expect(box()).toBeNull());
});

test("only a doc that has a page offers a fresh one", async () => {
  await go("README.md", "Team handbook");
  button("Document menu").click();
  await waitFor(() => button("Rename or move"));
  expect(() => button(ITEM)).toThrow();
  button("Document menu").click();
});

test("Replace beside Update page shows the creator and requires consent to trash another author's page", async () => {
  await scene("replace-author");
  await go("Engineering.md", "Engineering");
  await waitFor(() => button("Update page"));
  button("Replace").click();
  await reviewReplacement();
  const replace = await waitFor(() => button(REPLACE));
  expect(text()).toContain("Sam Reyes");
  expect(text()).toContain("Claude");
  expect(replace.disabled).toBe(true);
  expect(sent).toHaveLength(0);
  box()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
  await confirm();
  await waitFor(() => expect(text()).toContain("The page was replaced"));
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ path: "Engineering.md", changeAuthor: true });
});

test("says who is listed first, then what happens, what is lost and which docs link to it", async () => {
  await open("replace-names");
  await waitFor(() => button(REPLACE));
  const order = ["Claude and Cursor", "What happens", "API conventions", "Webhook delivery", "Confluence’s trash", "What is lost", "address of the page changes", "Comments, likes", "Team handbook", "On-call handover"];
  const places = order.map((part) => text().indexOf(part));
  expect(places.every((place) => place >= 0), order[places.indexOf(-1)]).toBe(true);
  expect(places).toEqual([...places].sort((a, b) => a - b));
  expect(sent).toEqual([]);
});

test("Replace is available under Actions in Go to", async () => {
  await go("Engineering.md", "Engineering");
  await waitFor(() => button("Update page"));
  await openActions();
  (await waitFor(() => button(ITEM))).click();
  await reviewReplacement();
  await waitFor(() => button(REPLACE));
});

test("a double click, a held Enter or a click before the plan could be read starts nothing", async () => {
  await open("replace-names");
  await waitFor(() => button(REPLACE));
  click(REPLACE);
  expect(document.activeElement).not.toBe(button(REPLACE));
  await settle();
  click(REPLACE, 2);
  const held = new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
  button(REPLACE).dispatchEvent(held);
  expect(held.defaultPrevented).toBe(true);
  await settle(50);
  expect(sent).toEqual([]);
});

test("replaces the page with the drawn pictures, and says what is left to do", async () => {
  await open("replace-names");
  await confirm();
  await waitFor(() => expect(text()).toContain("The page was replaced"));
  expect(sent).toEqual([{ path: "Engineering.md", approval: expect.any(String), comparison: expect.any(String), pictures: { 0: "AAAA" } }]);
  expect(box()!.querySelector<HTMLAnchorElement>('a[href*="/pages/9"]')?.textContent).toContain("Open the new page");
  expect(text()).toContain("Publish these docs again");
  expect(box()!.querySelector('a[href="#/Runbooks/on-call.md"]')?.textContent).toBe("On-call handover");
  button("Done").click();
  await waitFor(() => expect(document.querySelector(".page-link")?.getAttribute("href")).toMatch(/pages\/9\d\d$/));
});

test("when only you are listed it says so, and doing it anyway takes two steps", async () => {
  await open("replace-only-you");
  await waitFor(() => expect(text()).toContain("Only you are listed on this page"));
  expect(() => button(REPLACE)).toThrow();
  expect(text()).not.toContain("What is lost");
  button("Replace it anyway").click();
  await reviewReplacement();
  await waitFor(() => expect(text()).toContain("What is lost"));
  expect(sent).toEqual([]);
  await confirm();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ anyway: true });
});

test("a page that cannot be replaced says why, and has no button for it", async () => {
  await open("replace-blocked");
  await waitFor(() => expect(text()).toContain("Someone edited this page in Confluence."));
  expect(buttons()).toEqual(["Close", "Cancel", "Check again"]);
});

test("an old page that has to stay is named before and after", async () => {
  await open("replace-keeps-old");
  await waitFor(() => expect(text()).toContain("Someone else made this page."));
  expect(text()).not.toContain("goes to Confluence’s trash");
  await confirm();
  await waitFor(() => expect(text()).toContain("temporary title"));
  expect(text()).toContain("Someone else made this page.");
  expect(box()!.querySelector('a[href*="/pages/9"]')).toBeTruthy();
});

test("an earlier try that stopped is continued", async () => {
  await open("replace-continues");
  await waitFor(() => button("Continue"));
  expect(text()).toContain("stopped halfway");
  expect(() => button(REPLACE)).toThrow();
});

test("a plan that changed is shown again, and needs another yes", async () => {
  await open("replace-changes");
  await confirm();
  await reviewReplacement();
  await waitFor(() => expect(text()).toContain("Sam Rivera"));
  expect(text()).toContain("Something changed");
  await settle(100);
  expect(sent).toHaveLength(1);
});

test("a try that stops halfway says what exists now, and goes on from there", async () => {
  await open("replace-stops");
  await confirm();
  await waitFor(() => expect(text()).toContain("The old page is still whole."));
  expect(text()).toContain("Made the new page");
  button("Continue").click();
  await reviewReplacement();
  await waitFor(() => expect(text()).toContain("An earlier try stopped halfway"));
  expect(sent).toHaveLength(1);
  await confirm("Continue");
  await waitFor(() => expect(text()).toContain("The page was replaced"));
});

test("a half-made page can be dropped, after saying what goes and another yes", async () => {
  await open("replace-continues");
  await waitFor(() => button("Drop the half-made page…"));
  button("Drop the half-made page…").click();
  await waitFor(() => expect(text()).toContain("Engineering (new copy of"));
  expect(text()).toContain("keeps the page it has");
  expect(sent).toEqual([]);
  await confirm("Drop it");
  await waitFor(() => expect(text()).toContain("The half-made page is gone"));
  expect(sent).toEqual([{ path: "Engineering.md", approval: expect.any(String) }]);
  button("Done").click();
});

test("going back from dropping it shows the plan again, and a finished copy cannot be dropped", async () => {
  await open("replace-continues");
  (await waitFor(() => button("Drop the half-made page…"))).click();
  (await waitFor(() => button("Back"))).click();
  await reviewReplacement();
  await waitFor(() => button("Continue"));
  expect(sent).toEqual([]);
  button("Close").click();
  await waitFor(() => expect(box()).toBeNull());
  await open("replace-names");
  await waitFor(() => button(REPLACE));
  expect(() => button("Drop the half-made page…")).toThrow();
});

test("names files that came later, and docs that lose a picture", async () => {
  await open("replace-continues");
  await waitFor(() => expect(text()).toContain("rates.xlsx"));
  expect(text()).toContain("lose them");
});

test("closing the dialog does not stop the work, and the page tells how it ended", async () => {
  await open("replace-slow");
  await confirm();
  await waitFor(() => expect(text()).toContain("goes on"));
  expect(() => button("Cancel")).toThrow();
  button("Close").click();
  await waitFor(() => expect(box()).toBeNull());
  const notice = () => document.querySelector(".replacing")?.textContent ?? "";
  await waitFor(() => expect(notice()).toContain("Making a fresh page for “Engineering”"));
  await go("README.md", "Team handbook");
  expect(notice()).toContain("Engineering");
  await scene("replace-slow");
  await waitFor(() => expect(notice()).toContain("“Engineering” has a fresh page"));
  button("Show").click();
  await waitFor(() => expect(text()).toContain("The page was replaced"));
  button("Done").click();
  await waitFor(() => expect(notice()).toBe(""));
});

test("leaving a plan without a yes leaves nothing behind", async () => {
  await open("replace-names");
  await waitFor(() => button(REPLACE));
  await go("README.md", "Team handbook");
  await waitFor(() => expect(box()).toBeNull());
  expect(document.querySelector(".replacing")).toBeNull();
  await open("replace-only-you");
  await waitFor(() => expect(text()).toContain("Only you are listed"));
});

test("opening it again while it runs shows the same work and starts nothing new", async () => {
  await open("replace-slow");
  await confirm();
  await waitFor(() => expect(sent).toHaveLength(1));
  button("Close").click();
  await waitFor(() => expect(box()).toBeNull());
  button("Document menu").click();
  (await waitFor(() => button(ITEM))).click();
  await waitFor(() => expect(text()).toContain("goes on"));
  expect(sent).toHaveLength(1);
  await scene("replace-slow");
  await waitFor(() => button("Done"));
  button("Done").click();
});

test("a page that is being replaced already says so", async () => {
  await open("replace-busy");
  await confirm();
  await waitFor(() => expect(text()).toContain("already being replaced"));
  expect(text()).not.toContain("not clear");
});

test("when the answer gets lost it does not claim that nothing happened", async () => {
  await open("replace-names");
  await waitFor(() => button(REPLACE));
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") throw new TypeError("Failed to fetch");
    return transport(url, init);
  });
  await confirm();
  await waitFor(() => expect(text()).toContain("not clear how far it got"));
  button("Check again").click();
  await reviewReplacement();
  await waitFor(() => button(REPLACE));
});

test("without a connection it offers to connect, and comes back to the plan", async () => {
  await confluence.disconnect();
  await open("replace-names");
  await waitFor(() => expect(text()).toContain("Connect to Confluence first."));
  await confluence.connect("example.atlassian.net", "reader@example.test", "mock-only-value");
  button("Connect").click();
  await reviewReplacement();
  await waitFor(() => button(REPLACE));
});

test("offline it says so and can try again", async () => {
  await scene("replace-names");
  await go("Engineering.md", "Engineering");
  await waitFor(() => button("Update page"));
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.includes("confluence/replace")) throw new TypeError("Failed to fetch");
    return transport(url, init);
  });
  button("Document menu").click();
  (await waitFor(() => button(ITEM))).click();
  await waitFor(() => expect(text()).toContain("Can’t reach Galley"));
  vi.stubGlobal("fetch", transport);
  button("Check again").click();
  await reviewReplacement();
  await waitFor(() => button(REPLACE));
});
