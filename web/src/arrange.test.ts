// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { expect, vi } from "vitest";
import { tree } from "./tree";
import { button, test, waitFor } from "./testDesk";

const row = (title: string) => button("Copy link or path for " + title).closest<HTMLElement>(".tree-row")!;
const names = (list: Element | null | undefined) =>
  [...(list?.querySelectorAll(":scope > li > .tree-row > .copy-reference") ?? [])].map((item) => item.getAttribute("aria-label")!.replace("Copy link or path for ", ""));
const top = () => names(document.querySelector('nav[aria-label="Documents"] ul'));
const under = (title: string) => names(row(title).parentElement!.querySelector(":scope > ul"));

/** Each row is 40 pixels high here, so 2 is near the top edge, 20 the middle and 38 the bottom edge. */
function drag(from: string, to: string, y: number, drop = true) {
  const fire = (target: HTMLElement, type: string) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: y });
    Object.assign(event, { dataTransfer: { setData: vi.fn(), effectAllowed: "", dropEffect: "" } });
    target.dispatchEvent(event);
    return event;
  };
  vi.spyOn(row(to), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 200, 40));
  fire(row(from), "dragstart");
  const over = fire(row(to), "dragover");
  if (drop) fire(row(to), "drop");
  fire(row(from), "dragend");
  return over.defaultPrevented;
}

test("an arranged folder shows its own order, and a new doc comes last", () => {
  const doc = (path: string) => ({ path, title: path, modifiedAt: "", status: null });
  const docs = ["a.md", "b.md", "c.md", "plans/x.md"].map(doc);
  const paths = (arranged?: Record<string, string[]>) => tree(docs, { prefix: "", arranged }).map((item) => item.path);
  expect(paths()).toEqual(["plans", "a.md", "b.md", "c.md"]);
  expect(paths({ "": ["b.md", "plans/", "a.md", "gone.md"] })).toEqual(["b.md", "plans", "a.md", "c.md"]);
});

test("dragging to the edge of a row changes the order", async () => {
  const before = top();
  expect(before.indexOf("Team handbook")).toBeGreaterThan(before.indexOf("Engineering"));
  drag("Team handbook", "Engineering", 2);
  await waitFor(() => expect(top()[top().indexOf("Team handbook") + 1]).toBe("Engineering"));
  expect(top()).toHaveLength(before.length);
});

test("dragging onto a page puts the item under it, and the open document stays open", async () => {
  drag("Webhook delivery", "Runbooks", 20);
  await waitFor(() => expect(under("Runbooks").at(-1)).toBe("Webhook delivery"));
  expect(under("Engineering")).not.toContain("Webhook delivery");
  await waitFor(() => expect(location.hash).toBe("#/Runbooks/webhooks.md"));
  expect(document.querySelector("article h1")?.textContent).toBe("Webhook delivery");
});

test("a page cannot be dropped inside itself", () => {
  expect(drag("Runbooks", "On-call handover", 20, false)).toBe(false);
  expect(drag("Runbooks", "Runbooks", 20, false)).toBe(false);
});

test("Alt and the arrow keys arrange the focused item, and focus stays on it", async () => {
  const press = (title: string, key: string) => {
    const link = row(title).querySelector("a")!;
    link.focus();
    link.dispatchEvent(new KeyboardEvent("keydown", { key, altKey: true, bubbles: true, cancelable: true }));
  };
  const place = under("Runbooks").indexOf("Webhook delivery");
  press("Webhook delivery", "ArrowUp");
  await waitFor(() => expect(under("Runbooks").indexOf("Webhook delivery")).toBe(place - 1));
  await waitFor(() => expect(row("Webhook delivery").contains(document.activeElement)).toBe(true));
  press("Webhook delivery", "ArrowLeft");
  await waitFor(() => expect(top()[top().indexOf("Runbooks") + 1]).toBe("Webhook delivery"));
  await waitFor(() => expect(row("Webhook delivery").contains(document.activeElement)).toBe(true));
  press("Webhook delivery", "ArrowRight");
  await waitFor(() => expect(under("Runbooks").at(-1)).toBe("Webhook delivery"));
});

test("the Confluence view keeps the order of Confluence", async () => {
  button("Confluence").click();
  await waitFor(() => expect(document.querySelector('nav[aria-label="Documents"]')).toBeTruthy());
  expect(document.querySelector('.tree-row[draggable="true"]')).toBeNull();
});
