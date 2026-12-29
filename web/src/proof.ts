import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { Doc, DocSummary } from "../../src/core/types";
import { api, Conflict } from "./api";
import { historyApi } from "./versions";
import { changes, message, reconcile, type Draft } from "./model";

interface Snapshot {
  doc?: Doc;
  draft?: Draft;
  marks: number[];
  saving?: boolean;
  conflict?: Doc;
  failure?: string;
  loadError?: string;
  storageError?: string;
}

function readKeys(value: unknown) {
  if (Array.isArray(value) && value.every((key) => typeof key === "string")) return value as string[];
}

function readDraft(value: unknown) {
  if (
    value &&
    typeof value === "object" &&
    "text" in value &&
    "base" in value &&
    typeof value.text === "string" &&
    typeof value.base === "string"
  ) {
    return { text: value.text, base: value.base };
  }
}

// A pending save belongs to the file, even when the reader visits another page.
export class Proof {
  private writing?: Promise<void>;
  private listeners = new Set<() => void>();
  private state: Snapshot = { marks: [] };
  private baseline?: string[];
  private timer?: number;
  private revision = 0;
  private refreshPending = false;
  constructor(
    readonly path: string,
    private readonly key: string,
    readonly root?: string,
  ) {
    try {
      this.baseline = readKeys(JSON.parse(localStorage.getItem(key) ?? "null"));
      this.state.draft = readDraft(JSON.parse(sessionStorage.getItem(key) ?? "null"));
    } catch {
      this.storageWarning();
    }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = () => this.state;
  private patch(update: Partial<Snapshot>) {
    this.state = { ...this.state, ...update };
    this.listeners.forEach((listener) => listener());
  }
  private storageWarning() {
    this.patch({ storageError: "Browser storage unavailable. Save before closing this tab." });
  }
  private remember(keys: string[]) {
    this.baseline = keys;
    try {
      localStorage.setItem(this.key, JSON.stringify(keys));
    } catch {
      this.storageWarning();
    }
  }
  private persist(draft?: Draft) {
    try {
      if (draft) sessionStorage.setItem(this.key, JSON.stringify(draft));
      else sessionStorage.removeItem(this.key);
    } catch {
      this.storageWarning();
    }
    this.patch({ draft });
  }
  private show(doc: Doc, own = false) {
    const keys = doc.blocks.map((block) => block.key);
    if (own) {
      // A local save acknowledges the edited blocks. Carry untouched agent marks forward.
      const pending = this.state.marks.map((index) => this.state.doc!.blocks[index]!.key);
      this.remember(changes(pending, keys).map((index) => keys[index]!));
    }
    const marks = changes(this.baseline, keys);
    if (!own && !marks.length) this.remember(keys);
    this.patch({ doc, marks, loadError: undefined });
    try {
      localStorage.setItem(this.key + ":seen", doc.modifiedAt);
    } catch {
      this.storageWarning();
    }
  }
  markRead = () => {
    if (this.state.doc) this.remember(this.state.doc.blocks.map((block) => block.key));
    this.patch({ marks: [] });
  };
  refresh = async () => {
    if (this.state.saving) {
      this.refreshPending = true;
      return;
    }
    const revision = ++this.revision;
    try {
      const doc = await api.doc(this.path);
      if (revision !== this.revision) return;
      this.show(doc);
      const draft = this.state.draft;
      if (!draft) return;
      if (draft.text === doc.markdown) {
        this.persist();
        this.patch({ conflict: undefined, failure: undefined });
      } else if (draft.base !== doc.hash) this.patch({ conflict: doc });
      else this.schedule();
    } catch (error) {
      if (revision === this.revision) this.patch({ loadError: message(error) });
    }
  };
  type = (text: string) => {
    const base = this.state.draft?.base ?? this.state.doc?.hash;
    if (base === undefined) return;
    this.persist({ text, base });
    this.patch({ failure: undefined });
    this.schedule();
  };
  /** Puts another draft in place of this one, or none. */
  replaceDraft = (draft?: Draft) => {
    clearTimeout(this.timer);
    this.persist(draft);
    this.patch({ conflict: undefined, failure: undefined });
    if (draft) this.schedule();
  };
  private schedule() {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(this.save, 600);
  }
  save = () => {
    if (this.writing) return this.writing;
    clearTimeout(this.timer);
    this.writing = this.writeDraft().finally(() => {
      this.writing = undefined;
    });
    return this.writing;
  };

  async savedDocument(): Promise<Doc> {
    while (this.state.draft || this.writing) {
      if (this.state.conflict) throw new Error("Resolve the file conflict before publishing.");
      await this.save();
      if (this.state.failure) throw new Error("Could not save your edits. Retry the save before publishing.");
    }
    if (!this.state.doc || this.state.loadError) {
      throw new Error("Reload this document before publishing.");
    }
    return this.state.doc;
  }

  /** Puts an old version back. What was typed is saved first, so that it is kept as well. */
  restore = async (id: string) => {
    const doc = await this.savedDocument().catch(() => {
      throw new Error(this.state.conflict ? "Decide about the file conflict first. Then restore." : "Your last edits could not be saved, so nothing was restored.");
    });
    ++this.revision;
    this.patch({ saving: true });
    try {
      this.show(await historyApi.restore(this.path, id, doc.hash), true);
    } catch (error) {
      if (!(error instanceof Conflict)) throw error;
      this.show(error.current);
      throw new Error("The doc changed just now, so nothing was restored. Look at it first, then try again.");
    } finally {
      this.settle();
    }
  };

  private settle() {
    this.patch({ saving: false });
    if (!this.refreshPending) return;
    this.refreshPending = false;
    void this.refresh();
  }

  private async writeDraft() {
    const { draft, conflict, saving } = this.state;
    if (!draft || conflict || saving) return;
    ++this.revision;
    this.patch({ saving: true, failure: undefined });
    try {
      const doc = await api.save(this.path, draft.text, draft.base);
      if (doc.markdown !== draft.text) throw new Conflict(doc);
      const next = reconcile(this.state.draft ?? draft, draft.text, doc.hash);
      this.persist(next ?? undefined);
      this.show(doc, true);
      if (next) this.schedule();
    } catch (error) {
      if (error instanceof Conflict) {
        this.show(error.current);
        this.patch({ conflict: error.current });
      } else this.patch({ failure: message(error) });
    } finally {
      this.settle();
    }
  }
  /** Takes over text that was typed in a doc before it moved here. */
  adopt(draft: Draft) {
    this.persist(draft);
  }
  /** The doc is somewhere else now, and so is what was typed. */
  retire() {
    clearTimeout(this.timer);
    this.persist();
  }
  resolve = (mine: boolean) => {
    const { conflict, draft } = this.state;
    if (!conflict || !draft) return;
    this.persist(mine ? { ...draft, base: conflict.hash } : undefined);
    this.patch({ conflict: undefined, failure: undefined });
    if (mine) void this.save();
  };
}

const sessions = new Map<string, Proof>();
/** Before docs move or are replaced. Typed text belongs to a path, so it must be in the file by then. */
export async function saveEverything(root: string, included?: (path: string) => boolean) {
  if (!root) throw new Error("Wait for the folder to open, then try again.");
  for (const session of sessions.values()) {
    if (session.root !== root || (included && !included(session.path))) continue;
    const { draft, saving } = session.snapshot();
    if (!draft && !saving) continue;
    try {
      await session.savedDocument();
    } catch {
      throw new Error("Some of your edits are not saved yet. Open that doc, save it, then try again.");
    }
  }
}
export function sessionFor(root: string, path: string) {
  const key = keyFor(root, path);
  const session = sessions.get(key) ?? new Proof(path, key, root);
  sessions.set(key, session);
  return session;
}
function keyFor(root: string, path: string) {
  return JSON.stringify(["galley", root, path]);
}
/** What is remembered about a doc, and text not saved yet, goes along when it moves. */
export function carry(root: string, moves: [from: string, to: string][]) {
  const leaving = new Set(moves.map(([from]) => keyFor(root, from)));
  // All of it is read before anything is written, because two docs can swap places.
  const items = moves.map(([from, to]) => {
    const key = keyFor(root, from);
    const session = sessions.get(key);
    const draft = session?.snapshot().draft;
    session?.retire();
    sessions.delete(key);
    return { key, target: keyFor(root, to), to, draft, memory: ["", ":seen"].map((part) => [part, recall(key + part)] as const) };
  });
  for (const { key } of items) for (const part of ["", ":seen"]) store(key + part, null);
  for (const { target, to, draft, memory } of items) {
    const isOpen = sessions.has(target) && !leaving.has(target);
    if (!isOpen) for (const [part, value] of memory) if (value !== null) store(target + part, value);
    if (!draft) continue;
    const session = sessions.get(target) ?? new Proof(to, target, root);
    sessions.set(target, session);
    if (!session.snapshot().draft) session.adopt(draft);
  }
}
function recall(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function store(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* Then nothing is marked as read either. */
  }
}

const copyKey = (root: string) => JSON.stringify(["galley-copied", root]);
/** A space that was just copied is not news, so none of it is unread. What comes in after that is. */
export function noteCopy(root: string, docs: DocSummary[], isComplete: boolean) {
  if (!docs.length) return store(copyKey(root), null);
  if (!isComplete || recall(copyKey(root))) return;
  for (const { path, modifiedAt } of docs) store(keyFor(root, path) + ":seen", modifiedAt);
  store(copyKey(root), "yes");
}
export const isCopyNoted = (root: string) => recall(copyKey(root)) !== null;

export function unread(root: string, path: string, modified: string) {
  try {
    return localStorage.getItem(keyFor(root, path) + ":seen") !== modified;
  } catch {
    return false;
  }
}
export function useProof(root: string, path: string, revision: number) {
  const proof = useMemo(() => sessionFor(root, path), [root, path]);
  const snapshot = useSyncExternalStore(proof.subscribe, proof.snapshot);
  useEffect(() => {
    if (root && path) void proof.refresh();
  }, [proof, root, path, revision]);
  useEffect(() => {
    function warn(event: BeforeUnloadEvent) {
      if ([...sessions.values()].some((item) => item.snapshot().draft)) event.preventDefault();
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);
  return { proof, ...snapshot };
}
