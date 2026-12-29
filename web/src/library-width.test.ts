// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { expect, vi } from "vitest";
import { button, test, waitFor } from "./testDesk";

const handle = () => document.querySelector<HTMLElement>('[role=separator][aria-label="Resize library"]');
const width = (value: number) => waitFor(() => expect(handle()?.getAttribute("aria-valuenow")).toBe(String(value)));
const press = (key: string) => handle()!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

test("resizes the desktop library by keyboard within the available space", async () => {
  await width(264);
  const control = handle()!;
  expect(control.getAttribute("aria-orientation")).toBe("vertical");
  expect(control.tabIndex).toBe(0);
  press("ArrowRight");
  await width(280);
  press("ArrowLeft");
  await width(264);
  press("Home");
  await width(240);
  press("End");
  await width(512);
  window.innerWidth = 760;
  window.dispatchEvent(new Event("resize"));
  await width(380);
  window.innerWidth = 1024;
  window.dispatchEvent(new Event("resize"));
  await width(512);
  control.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  await width(264);
});

test("remembers a completed drag across hiding and reopening the library", async () => {
  const control = handle();
  expect(control).not.toBeNull();
  control!.setPointerCapture = vi.fn();
  const point = (type: string, clientX: number) =>
    control!.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, clientX }), { pointerId: 1 }));
  point("pointerdown", 262);
  expect(control!.setPointerCapture).toHaveBeenCalledWith(1);
  point("pointermove", 420);
  await width(422);
  point("pointerup", 420);
  button("Hide library").click();
  await waitFor(() => expect(handle()).toBeNull());
  button("Show library").click();
  await width(422);
});
