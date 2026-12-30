// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { afterEach, expect, vi } from "vitest";
import { link } from "./model";
import { button, test, transport, waitFor } from "./testDesk";

const status = () => document.querySelector(".export-folder [role=status]")?.textContent;
afterEach(async () => {
  vi.stubGlobal("fetch", transport);
  if (document.querySelector("dialog")) button("Close").click();
  await waitFor(() => expect(document.querySelector("dialog")).toBeNull());
});

test("a folder downloads as a ZIP file with its name, and says what was not found", async () => {
  const saved: string[] = [];
  Object.assign(URL, { createObjectURL: () => "blob:zip", revokeObjectURL: () => undefined });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.download); });
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (!url.includes("/export?")) return transport(url, init);
    asked.push(new URL(url, location.href).searchParams.get("folder")!);
    return new Response("zip", { headers: { "x-galley-left-out": "1" } });
  });
  button("Copy link or path for Engineering").click();
  await waitFor(() => button("Download ZIP"));
  button("Download ZIP").click();
  await waitFor(() => expect(status()).toContain("Left out 1 linked file"));
  expect(asked).toEqual(["Engineering/"]);
  expect(saved).toEqual(["Engineering.zip"]);
  click.mockRestore();
  button("Document").click();
  await waitFor(() => expect(() => button("Download ZIP")).toThrow());
});

test("an open folder can be saved as Markdown files, and a problem is shown", async () => {
  location.hash = link("Engineering/");
  await waitFor(() => button("Save to Downloads"));
  button("Save to Downloads").click();
  await waitFor(() => expect(status()).toContain("/Users/alex/Downloads/Engineering"));
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) =>
    url.endsWith("/export") ? Response.json({ error: "Galley could not write there." }, { status: 409 }) : transport(url, init));
  button("Save to Downloads").click();
  await waitFor(() => expect(document.querySelector(".export-folder [role=alert]")?.textContent).toBe("Galley could not write there."));
  expect(status()).toBe("");
});
