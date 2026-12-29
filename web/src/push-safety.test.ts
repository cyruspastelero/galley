// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { flushSync } from "react-dom";
import { afterEach, expect, vi } from "vitest";
import { sessionFor } from "./proof";
import { button, path, test, transport, waitFor } from "./testDesk";

const proof = () => sessionFor("/workspace/handbook", path);
const step = { title: "Webhook delivery", action: "update", path, url: "", detail: "", notes: [] };
const removal = { ...step, title: "Old notes", action: "delete", path: "old.md" };
const plan = { site: "example.atlassian.net", approval: "fixture", steps: [step, removal], leftOut: [] };
const dialog = () => document.querySelector('dialog[aria-label="Push to Confluence"]');

afterEach(async () => {
  vi.stubGlobal("fetch", transport);
  proof().replaceDraft(undefined);
  if (dialog()) {
    dialog()!.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click();
    await waitFor(() => expect(dialog()).toBeNull());
  }
});

test("closing during picture preparation cannot silently send the push", async () => {
  let release!: () => void;
  const waiting = new Promise<void>((ready) => { release = ready; });
  const current = proof().snapshot().doc;
  expect(current).toBeDefined();
  let held = false;
  let hiddenWrites = 0;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.startsWith("/__mock/confluence/push")) {
      if (init?.method !== "POST") return Response.json(plan);
      if (!dialog()) hiddenWrites++;
      return Response.json({ done: plan.steps, failed: null });
    }
    if (url.startsWith("/__mock/doc?")) {
      held = true;
      await waiting;
      return Response.json({ ...current, assets: [] });
    }
    return transport(url, init);
  });
  button("Push to Confluence").click();
  (await waitFor(() => button("Make 2 changes, delete 1"))).click();
  await waitFor(() => expect(held).toBe(true));
  const close = dialog()!.querySelector<HTMLButtonElement>('[aria-label="Close"]')!;
  flushSync(() => close.click());
  release();
  // An empty asset list leaves only resolved promises between the document response and POST.
  await new Promise<void>((ready) => setImmediate(ready));
  expect(hiddenWrites).toBe(0);
});

test("a failed edit prevents offering to push the older text", async () => {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "PUT") return Response.json({ error: "Disk full" }, { status: 500 });
    if (url.startsWith("/__mock/confluence/push")) return Response.json(plan);
    return transport(url, init);
  });
  proof().type("# Webhook delivery\n\nUnsaved changes");
  await proof().save();
  expect(proof().snapshot().failure).toBe("Disk full");
  button("Push to Confluence").click();
  await waitFor(() => expect(dialog()?.querySelector('[role="alert"], button.danger')).toBeTruthy());
  expect(dialog()?.querySelector("button.danger")).toBeNull();
});
