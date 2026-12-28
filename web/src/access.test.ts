// @vitest-environment jsdom
import { beforeEach, expect, test } from "vitest";
import type { Doc } from "../../src/core/types";
import { accessKey, rememberKey, unlockFiles } from "./access";

beforeEach(() => {
  localStorage.clear();
  history.replaceState(null, "", "/?open#key=abc_-1");
});

test("keeps the key from the link and takes it out of the address bar", () => {
  rememberKey();
  expect(accessKey()).toBe("abc_-1");
  expect(location.href).not.toContain("abc_-1");
});

test("leaves a link to a document alone", () => {
  history.replaceState(null, "", "/#/plans/a.md");
  rememberKey();
  expect(accessKey()).toBe("");
  expect(location.hash).toBe("#/plans/a.md");
});

test("adds the key to local files and never to other sites or to text", () => {
  rememberKey();
  const html = '<img src="/files/a.png"><a href="https://example.com/files/b">b</a><code>src=&quot;/files/c&quot;</code>';
  const doc = unlockFiles({ assets: [], blocks: [{ key: "1", html, line: 1 }] } as unknown as Doc);
  expect(doc.blocks[0]!.html).toBe(
    '<img src="/files/a.png?key=abc_-1"><a href="https://example.com/files/b">b</a><code>src=&quot;/files/c&quot;</code>',
  );
});
