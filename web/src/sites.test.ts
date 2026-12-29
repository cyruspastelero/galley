// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { beforeEach, expect, vi } from "vitest";
import { scene } from "./mock";
import type { SitesScene } from "./mockConfluence";
import { button, fill, openActions, test, transport, waitFor } from "./testDesk";

const HOME = "example.atlassian.net";
const TEAM = "platform-team.atlassian.net";
let sent: { url: string; body: Record<string, unknown> }[] = [];

const setSites = (name: SitesScene) => transport("/__mock/scene?name=" + name);
const text = (selector: string) => document.querySelector(selector)?.textContent ?? "";
const has = (label: string) => [...document.querySelectorAll("button")].some((item) => item.textContent === label);
function chooser(within: string) {
  const select = document.querySelector<HTMLSelectElement>(within + ' select[name="site"]');
  if (!select) throw new Error("No choice of a site in " + within);
  return select;
}
function pick(within: string, site: string) {
  const select = chooser(within);
  select.value = site;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}
const find = <T extends HTMLElement>(selector: string) =>
  waitFor(() => {
    const element = document.querySelector<T>(selector);
    if (!element) throw new Error("Missing " + selector);
    return element;
  });
async function open(path: string, title: string) {
  location.hash = "#/" + path;
  await waitFor(() => expect(text("article h1")).toBe(title));
}
async function command(label: string) {
  await openActions();
  const actions = [...document.querySelectorAll<HTMLButtonElement>('dialog button[role="option"]')];
  const action = actions.find((item) => item.textContent === label);
  if (!action) throw new Error("Missing action " + label);
  action.click();
}
const lastTo = (end: string) => sent.filter(({ url }) => url.endsWith(end)).at(-1)?.body;

beforeEach(async () => {
  sent = [];
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (init?.body) sent.push({ url, body: JSON.parse(String(init.body)) });
    return transport(url, init);
  });
  await setSites("sites-mixed");
});

test("a new doc is not published before the reader says which site it is for, and the next doc asks again", async () => {
  await open("README.md", "Team handbook");
  (await waitFor(() => button("Publish"))).click();
  await waitFor(() => expect([...chooser(".publish").options].map(({ text }) => text)).toEqual(["Choose a site", TEAM, HOME]));
  expect(chooser(".publish").value).toBe("");
  expect(has("Create page")).toBe(false);
  pick(".publish", HOME);
  const space = await find<HTMLInputElement>('.publish input[name="space"]');
  space.focus();
  fill(space, "Engin");
  (await find('.publish [role="option"]')).click();
  const create = await waitFor(() => button("Create page"));
  expect(create.previousElementSibling?.textContent).toBe("On " + HOME);
  create.click();
  await waitFor(() => expect(text(".publish")).toContain("Page created"));
  expect(lastTo("/publish")).toMatchObject({ site: HOME });
  button("Close publish panel").click();

  await open("Plans/search.md", "Search rollout");
  (await waitFor(() => button("Publish"))).click();
  await waitFor(() => expect(chooser(".publish").value).toBe(""));
  expect(JSON.stringify(localStorage)).not.toMatch(/"galley-site/);
  button("Close publish panel").click();
});

test("a doc that has a page offers no other site, and says where it goes beside the button", async () => {
  await open("Engineering.md", "Engineering");
  (await waitFor(() => button("Update page"))).click();
  const update = await find(".publish .primary");
  expect(update.textContent).toBe("Review changes");
  expect(update.previousElementSibling?.textContent).toBe("On " + HOME);
  await waitFor(() => expect(text("dialog")).toContain(HOME));
  expect(document.querySelector(".publish select")).toBeNull();
  (await waitFor(() => button("Cancel"))).click();
  button("Close publish panel").click();
});

test("a parent page of one site is not suggested on the other", async () => {
  await open("Runbooks/on-call.md", "On-call handover");
  (await waitFor(() => button("Publish"))).click();
  await waitFor(() => expect(text(".publish")).toContain("From Runbooks/index.md"));
  expect(chooser(".publish").value).toBe(TEAM);
  pick(".publish", HOME);
  await waitFor(() => expect(text(".publish .identity")).toContain(HOME));
  await find('.publish input[name="space"]');
  expect(text(".publish")).not.toContain("From Runbooks/index.md");
  button("Close publish panel").click();
});

test("a push of a mixed folder asks for the site, then names it and the docs it leaves out", async () => {
  await command("Push all changes to Confluence");
  await waitFor(() => expect(chooser("dialog").value).toBe(""));
  expect(text("dialog")).not.toContain("Moved plan");
  pick("dialog", HOME);
  const push = await waitFor(() => button("Make 2 changes, delete 1"));
  expect(text("dialog")).toContain("1 doc left out. It belongs to " + TEAM);
  expect(text("dialog")).toContain("Runbooks/index.md");
  expect(push.closest(".actions")?.previousElementSibling?.textContent).toBe("These changes go to " + HOME + " only.");
  push.click();
  await waitFor(() => expect(text("dialog")).toContain("2 changes made in Confluence."));
  expect(lastTo("/push")).toMatchObject({ site: HOME });
  button("Done").click();
});

test("importing my own space asks whose, and an address does not", async () => {
  await command("Import from Confluence");
  await waitFor(() => chooser("dialog"));
  expect(button("Import").disabled).toBe(true);
  pick("dialog", TEAM);
  await waitFor(() => expect(button("Import").disabled).toBe(false));
  button("Import").click();
  await waitFor(() => expect(text("dialog")).toContain("Copied here"));
  expect(lastTo("/import")).toEqual({ page: null, site: TEAM });
  button("Done").click();
  await command("Import from Confluence");
  const pages = await find<HTMLSelectElement>("dialog select");
  pages.value = "link";
  pages.dispatchEvent(new Event("change", { bubbles: true }));
  await waitFor(() => expect(document.querySelector('dialog select[name="site"]')).toBeNull());
  expect(button("Import").disabled).toBe(false);
  button("Cancel").click();
});

test("another site can be connected while one is, and the first stays", async () => {
  await setSites("sites-one");
  await command("Connect a Confluence site");
  const site = await find<HTMLInputElement>('dialog input[name="site"]');
  await waitFor(() => expect(text("dialog")).toContain(HOME + " stays connected"));
  fill(site, TEAM);
  fill(document.querySelector<HTMLInputElement>('dialog input[name="email"]')!, "reader@example.test");
  fill(document.querySelector<HTMLInputElement>('dialog input[name="token"]')!, "mock-only-value");
  button("Connect").click();
  await waitFor(() => expect(document.querySelector("dialog")).toBeNull());
  await waitFor(() => expect(text(".toast")).toContain("Connected"));
  expect(await (await transport("/__mock/confluence/sites")).json()).toMatchObject({ sites: [TEAM, HOME] });
});

test("the publish panel can connect another site too", async () => {
  await setSites("sites-one");
  await open("Plans/search.md", "Search rollout");
  (await waitFor(() => button("Publish"))).click();
  (await waitFor(() => button("Connect another site"))).click();
  await find('.publish input[name="token"]');
  button("Cancel").click();
  await waitFor(() => expect(document.querySelector('.publish input[name="token"]')).toBeNull());
  button("Close publish panel").click();
});

test("with one site connected nothing asks for a site", async () => {
  await setSites("sites-one");
  await command("Push all changes to Confluence");
  await waitFor(() => button("Make 2 changes, delete 1"));
  expect(document.querySelector('dialog select[name="site"]')).toBeNull();
  expect(text("dialog")).not.toContain(HOME);
  button("Cancel").click();
});

test("copying the personal space waits for the site, and says which one it copies", async () => {
  document.querySelector<HTMLElement>("#view-confluence")!.click();
  await waitFor(() => chooser(".setup"));
  const copy = button("Copy my personal space");
  expect(copy.disabled).toBe(true);
  pick(".setup", HOME);
  await waitFor(() => expect(copy.disabled).toBe(false));
  copy.click();
  await waitFor(() => expect(text(".space")).toContain("Synced"));
  expect(lastTo("/mirror/start")).toEqual({ site: HOME });
  await command("Review changes for Confluence");
  await waitFor(() => expect(text("dialog")).toContain("Confluence already matches this folder."));
  expect(document.querySelector('dialog select[name="site"]')).toBeNull();
  button("Cancel").click();
  scene("none");
});
