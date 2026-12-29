import { expect, it } from "vitest";
import { isAgentName, isLine, isLiveEdit } from "../src/core/live.js";

it("accepts short, readable agent labels in different scripts", () => {
  for (const label of ["Codex", "Claude Code", "Editor 2 (docs)", "書き手", "Équipe-A"]) {
    expect(isAgentName(label), label).toBe(true);
  }
  for (const label of [null, 7, "", " ", " Codex", "Codex ", "a\nb", "a\u202eb", "/tmp/doc.md", "a@b.c", "a".repeat(49)]) {
    expect(isAgentName(label)).toBe(false);
  }
});

it("counts source lines starting at one", () => {
  expect(isLine(1)).toBe(true);
  for (const line of [null, "", -4, 0, 2.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect(isLine(line)).toBe(false);
  }
});

it("accepts a complete report only for a relative Markdown path", () => {
  const edit = { path: "Project #1/Notes.md", line: null, agent: "Codex", expiresAt: Date.now() + 30_000 };
  expect(isLiveEdit(edit)).toBe(true);
  expect(isLiveEdit({ ...edit, line: 4 })).toBe(true);
  for (const path of ["/etc/file.md", "docs/../a.md", "a//b.md", ".hidden/a.md", "etc/secret", "C:\\note.md", ""]) {
    expect(isLiveEdit({ ...edit, path })).toBe(false);
  }
  for (const patch of [{ agent: "" }, { expiresAt: "later" }, { expiresAt: -5 }, { line: 0 }, { line: undefined }]) {
    expect(isLiveEdit({ ...edit, ...patch })).toBe(false);
  }
  expect(isLiveEdit(null)).toBe(false);
});
