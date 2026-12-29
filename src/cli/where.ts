import { join, posix } from "node:path";
import { fileName, fitsPath } from "../confluence/file-name.js";
import { PageLinks } from "../confluence/links.js";
import { folderOf, originOf } from "../confluence/mirror-docs.js";
import { isRunning, isWithin, Mirrors } from "../confluence/mirrors.js";
import { encodePath } from "../core/html.js";
import { DocStore, foldCase, isDocPath } from "../server/store.js";
import { print, printJson } from "./output.js";
import { UsageError } from "./usage.js";

type Listed = Awaited<ReturnType<DocStore["listHashed"]>>[number];
const heading = (title: string): string => foldCase(title).replace(/\s+/g, " ").trim();
const words = (title: string): string => foldCase(title).replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Stay inside the requested folder. A personal copy always needs an explicit opt-in, even when paused. */
async function scope(folder: string, mine: boolean) {
  const root = await DocStore.open(folder);
  const mirrors = Object.entries(await new Mirrors().all()).map(([base, record]) => ({ base, record, path: join(base, record.folder) }));
  const inside = mirrors.find(({ path }) => root.root === path || isWithin(root.root, path));
  if (inside && !mine) throw new UsageError("This folder is in a personal copy. Use --mine only if the reader asked for it.");
  const selected = mine ? inside ?? mirrors.find(({ base }) => base === root.root) : undefined;
  if (mine) {
    const record = selected?.record;
    if (!record?.isReady || !record.isSynced || !record.lastSyncedAt || record.error || isRunning(record) || record.conflicts.length) {
      throw new UsageError("This folder needs a synced personal copy with no unfinished sync or conflicts before you can use --mine.");
    }
  }
  const prefix = selected && !inside ? selected.record.folder : "";
  const store = prefix ? await root.within(prefix) : root;
  const excluded = mirrors.filter((mirror) => mirror !== selected).map(({ path }) => foldCase(path));
  const allowed = (path: string) => {
    const file = foldCase(join(store.root, path));
    return !excluded.some((other) => file === other || isWithin(file, other));
  };
  return { root: root.root, store, prefix, allowed, record: selected?.record, linkRoot: selected?.path ?? store.root };
}

/** A group can already have a parent page, or just a folder of related docs. */
function groups(docs: Listed[], folders: Set<string>) {
  const pages = new Map<string, Listed[]>();
  for (const doc of docs) {
    const folder = folderOf(doc.path);
    if (folder) pages.set(folder, [...(pages.get(folder) ?? []), doc]);
  }
  return [...new Set([...folders, ...pages.keys()])].map((folder) => {
    const parents = pages.get(folder) ?? [];
    const names = [posix.basename(folder), folder, ...parents.map((doc) => doc.title)].map(words).filter(Boolean);
    const choices = parents.length ? parents.map((doc) => doc.path) : [`${folder}/`];
    return { folder, choices, names };
  });
}

/** Match complete leading words. "Payment" should never send a page into "Payments". */
function placement(title: string, docs: Listed[], folders: Set<string>) {
  const topic = words(title);
  const candidates = groups(docs, folders);
  const near = candidates.filter(({ names }) => names.includes(topic));
  if (near.length) return { choices: near.flatMap((candidate) => candidate.choices) };
  const matches = candidates.map(({ folder, choices, names }) => {
    const length = Math.max(0, ...names.filter((name) => topic.startsWith(`${name} `)).map((name) => name.length));
    return { folder, choices, length };
  });
  const longest = matches.reduce((length, match) => Math.max(length, match.length), 0);
  const best = matches.filter((match) => longest > 0 && match.length === longest);
  const choices = best.flatMap((candidate) => candidate.choices);
  if (choices.length > 1) return { choices };
  const folder = best[0]?.folder ?? "";
  const name = fileName(topic.slice(longest).trim());
  return { path: posix.join(folder, `${name}.md`) };
}

function parentOf(path: string, docs: Listed[]): string | null {
  for (let folder = posix.dirname(path); folder !== "."; folder = posix.dirname(folder)) {
    for (const parent of [`${folder}.md`, `${folder}/index.md`]) {
      if (parent !== path && docs.some((doc) => doc.path === parent)) return parent;
    }
  }
  return null;
}

function link(from: string, to: string): string {
  return encodePath(posix.relative(posix.dirname(from), to)).replaceAll("(", "%28").replaceAll(")", "%29");
}

/** A missing file can still own a page. Reusing its path would make the next push update that page. */
async function checkVacancy(store: DocStore, path: string, linkRoot: string): Promise<void> {
  const folder = posix.dirname(path);
  if (folder !== "." && !(await store.isGone(folder))) await store.within(folder);
  if (!(await store.isGone(path))) throw new UsageError(`"${path}" is already taken. Check the folder first.`);
  // The personal copy keeps its trash at the root, even for an agent working in one subfolder.
  const links = await new PageLinks(linkRoot).all();
  const target = foldCase(join(store.root, path));
  if (Object.keys(links).some((known) => foldCase(join(linkRoot, originOf(known))) === target)) {
    throw new UsageError(`"${path}" still belongs to a Confluence page. Check the missing doc before reusing this path.`);
  }
}

/** Read-only advice. The agent still creates with `galley new`, which checks again and never overwrites. */
export async function planDoc(title: string, folder: string, mine: boolean) {
  if (!words(title) || /[\p{Cc}\\]|^\s*\/|(?:^|\/)\.\.(?:\/|$)/u.test(title)) throw new UsageError("Use one short title, without a path or line breaks.");
  const { root, store, prefix, allowed, record, linkRoot } = await scope(folder, mine);
  const folders = new Set<string>();
  const docs = await store.listHashed((path, entry) => {
    if (entry.isSymbolicLink() || !allowed(path)) return false;
    if (entry.isDirectory()) folders.add(path);
    return true;
  });
  const relative = (path: string) => posix.join(prefix, path);
  const choose = (choices: string[]) => ({
    action: "choose" as const, root, path: null, parent: null, linkToParent: null, linkFromParent: null, choices: choices.map(relative).sort(),
  });
  const exact = docs.filter((doc) => heading(doc.title) === heading(title));
  if (exact.length > 1) return choose(exact.map((doc) => doc.path));
  const existing = exact[0];
  if (!existing && record?.nodes.some((node) => node.kind === "page" && heading(node.title) === heading(title))) {
    throw new UsageError("The personal space already has a page with this title outside the docs listed here. Find that page first.");
  }
  const target = existing ?? placement(title, docs, folders);
  if (target.path === undefined) return choose(target.choices);
  const path = target.path;
  if (!allowed(path) || !isDocPath(path) || !fitsPath(store.root, path.slice(0, -3)) || (await store.locate(path)) !== join(store.root, path)) {
    throw new UsageError(`"${path}" cannot be used as a doc in this folder. Choose another title.`);
  }
  if (existing) {
    if (!existing.hash || (await store.isLink(path))) throw new UsageError(`"${path}" is not a readable, regular doc.`);
  } else {
    const occupied = docs.find((doc) => foldCase(doc.path) === foldCase(path));
    if (occupied) return choose([occupied.path]);
    await checkVacancy(store, path, linkRoot);
  }
  const parent = parentOf(path, docs);
  return {
    action: existing ? ("edit" as const) : ("create" as const), root, path: relative(path), parent: parent && relative(parent),
    linkToParent: parent && link(path, parent), linkFromParent: parent && link(parent, path), choices: [],
  };
}

export async function where(title: string, folder: string, mine: boolean, isJson: boolean): Promise<void> {
  const plan = await planDoc(title, folder, mine);
  if (isJson) return printJson(plan);
  print(`In ${plan.root}`);
  if (plan.action === "choose") return print(`Check these matches before writing:\n${plan.choices.join("\n")}`);
  print(`${plan.action === "edit" ? "Edit" : "Create"} ${plan.path}`);
  if (plan.parent) print(`Parent: ${plan.parent}\nLink to parent: ${plan.linkToParent}\nLink from parent: ${plan.linkFromParent}`);
}
