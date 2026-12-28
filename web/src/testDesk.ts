import { afterAll, beforeAll, expect, test as scenario, vi } from "vitest";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { serve } from "./mock";

export const test = (name: string, run: () => void | Promise<void>) => scenario(name, run, 20000);
export const waitFor = <T>(assertion: () => T) => vi.waitFor(assertion, { timeout: 8000 });
export const path = "Engineering/webhooks.md";

// Connect the browser code to Vite's in-memory fixture without opening a port.
export async function transport(url: string, init?: RequestInit) {
  expect(url.startsWith("/__mock/")).toBe(true);
  if (init?.method) expect(init.headers).toHaveProperty("x-galley", "1");
  const request = Object.assign(Readable.from([init?.body ?? ""]), {
    url: url.slice("/__mock".length),
    method: init?.method ?? "GET",
  });
  let body = "";
  const response = {
    setHeader: vi.fn(),
    end: (data: string) => {
      body = data;
    },
    statusCode: 200,
  };
  await serve(request as IncomingMessage, response as unknown as ServerResponse);
  return new Response(body, { status: response.statusCode });
}
export const clipboard: Record<string, Promise<Blob>>[] = [];
export class Events {
  static stream: Events;
  constructor() {
    Events.stream = this;
  }
  onmessage?: (event: { data: string }) => void;
  close() {}
  change() {
    this.onmessage?.({ data: JSON.stringify({ path, type: "changed" }) });
  }
}
export function button(label: string) {
  const target = [...document.querySelectorAll("button")].find(
    (el) => el.ariaLabel === label || el.textContent === label,
  );
  if (!target) throw new Error("Missing button " + label);
  return target;
}
export function key(key: string, metaKey = false) {
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key, metaKey, bubbles: true, cancelable: true }));
}
beforeAll(async () => {
  document.body.innerHTML = '<div id="root"></div>';
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal("EventSource", Events);
  vi.stubGlobal("fetch", transport);
  vi.stubGlobal(
    "ClipboardItem",
    class {
      constructor(items: Record<string, Promise<Blob>>) {
        clipboard.push(items);
      }
    },
  );
  Object.defineProperty(navigator, "clipboard", { value: { write: async () => {} } });
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  // No canvas in jsdom. Exercise the fallback path here, and PNG conversion in images.test.ts.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  Element.prototype.scrollIntoView = vi.fn();
  Range.prototype.getClientRects = () => Object.assign([], { item: () => null });
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  await import("./main");
  await waitFor(() =>
    expect(document.querySelector("article h1")?.textContent, document.body.textContent ?? "").toBe(
      "Webhook delivery",
    ),
  );
}, 20000);
afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

export function fill(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
