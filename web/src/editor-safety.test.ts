// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://localhost/?mock"}
import { afterEach, expect, vi } from "vitest";
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { api } from "./api";
import { edit } from "./mock";
import { Proof, saveEverything, sessionFor } from "./proof";
import { button, Events, path, test, transport, waitFor } from "./testDesk";

const root = "/workspace/handbook";

afterEach(() => {
  vi.stubGlobal("fetch", transport);
  localStorage.removeItem("galley-key");
});

test("undo leaves an agent's update alone and still undoes local typing", async () => {
  button("Edit").click();
  const editor = await waitFor(() => EditorView.findFromDOM(document.querySelector(".cm-content") ?? document.body) ?? expect.fail("Editor not ready"));
  const text = "# Webhook delivery\n\nA teammate changed this.";
  edit(path, text);
  Events.stream.change();
  await waitFor(() => expect(editor.state.doc.toString()).toBe(text));
  expect(undo(editor)).toBe(false);
  expect(sessionFor(root, path).snapshot().draft).toBeUndefined();
  editor.dispatch({ changes: { from: text.length, insert: " My typing." } });
  expect(undo(editor)).toBe(true);
  await sessionFor(root, path).save();
  expect((await api.doc(path)).markdown).toBe(text);
  button("Read").click();
});

test("a new key after restart keeps the tab bound to its original folder", async () => {
  const sent: Headers[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    sent.push(new Headers(init?.headers));
    return transport(url, init);
  });
  localStorage.setItem("galley-key", "after-restart");
  const current = await api.state();
  const doc = await api.doc("README.md");
  await api.save(doc.path, doc.markdown, doc.hash);
  expect(current.root).toBe(root);
  expect(sent.every((headers) => headers.get("x-galley") === "after-restart")).toBe(true);
  expect(sent.every((headers) => headers.get("x-galley-root") === encodeURIComponent(root))).toBe(true);
});

test("a local link refuses the wrong workspace after the browser reconnects", async () => {
  const original = location.href;
  history.replaceState(null, "", "/?mock&workspace=aaaaaaaaaaaaaaaaaaaaaaaa#/Engineering/webhooks.md");
  try {
    await expect(api.state()).rejects.toMatchObject({ code: "wrong-root" });
  } finally {
    history.replaceState(null, "", original);
  }
});

test("flushing a folder only writes drafts from that folder and the selected paths", async () => {
  const selected = sessionFor(root, "Engineering/api.md");
  const other = sessionFor("/workspace/other", "Engineering/api.md");
  const outside = sessionFor(root, "Plans/search.md");
  await Promise.all([selected.refresh(), other.refresh(), outside.refresh()]);
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "PUT") paths.push(JSON.parse(String(init.body)).path);
    return transport(url, init);
  });
  other.type("Other folder");
  outside.type("Excluded from the operation");
  selected.type("Selected doc");
  try {
    await saveEverything(root, (path) => path.startsWith("Engineering/"));
    expect(paths).toEqual(["Engineering/api.md"]);
    expect(other.snapshot().draft?.text).toBe("Other folder");
    expect(outside.snapshot().draft?.text).toBe("Excluded from the operation");
    expect((await api.doc("Engineering/api.md")).markdown).toBe("Selected doc");
  } finally {
    for (const session of [selected, other, outside]) session.replaceDraft();
  }
});

test("typing during a save never adopts another writer's text as its base", async () => {
  const path = "Runbooks/incident.md";
  const proof = new Proof(path, "edited-during-save");
  await proof.refresh();
  const previous = proof.snapshot().doc!;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method !== "PUT") return transport(url, init);
    await transport(url, init);
    edit(path, "Added on disk after the save");
    return transport("/__mock/doc?path=" + encodeURIComponent(path));
  });
  proof.type("First edit");
  const saving = proof.save();
  proof.type("Continued typing");
  await saving;
  try {
    expect(proof.snapshot().draft).toEqual({ text: "Continued typing", base: previous.hash });
    expect(proof.snapshot().conflict?.markdown).toBe("Added on disk after the save");
    await expect(proof.savedDocument()).rejects.toThrow(/conflict/);
  } finally {
    proof.replaceDraft();
  }
});
