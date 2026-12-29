import { lstat } from "node:fs/promises";
import { posix, resolve } from "node:path";
import { type PageFacts, pageFacts } from "../core/page-facts.js";
import { DocStore, StoreError } from "../server/store.js";
import type { AdfNode } from "./adf.js";
import { type Authors, pageKey, readAuthors } from "./authors.js";
import { isDrawioName } from "./drawio.js";
import { type PageLink, PageLinks } from "./links.js";
import { folderOf } from "./mirror-docs.js";
import { isWithin, mirrorAbove, type MirrorRecord } from "./mirrors.js";
import type { Waiting } from "./pace.js";
import { listAccounts } from "./settings.js";

/** From where on a page counts as long, deep or old. Printed with the survey, so nobody has to guess. */
export const LIMITS = { longWords: 3000, deepLevels: 4, oldDays: 365 };

/** In the order to look at them. */
export const NEEDS = ["draw.io", "kept-parts", "empty", "stub", "same-title", "same-text", "deep", "alone-at-top", "long", "old", "broken-links", "names", "authors", "unreadable"] as const;
export type Need = (typeof NEEDS)[number];

export interface SurveyPage {
  path: string;
  title: string;
  pageId: string | null;
  url: string | null;
  isHome: boolean;
  /** How many pages or folders are above it. 0 at the top. */
  depth: number;
  /** How many pages are right under it. */
  children: number;
  words: number | null;
  content: PageFacts["content"];
  /** draw.io macros that are still on it, and the files Galley has for them. */
  drawio: number;
  drawioFiles: number;
  /** Other parts only the Confluence page has. */
  kept: string[];
  brokenLinks: string[];
  /** Pages on the same site that have no doc in this folder. They may exist all the same. */
  linksElsewhere: string[];
  /** The day it last changed in Confluence, and the latest day it mentions. */
  changedAt: string | null;
  newestDate: string | null;
  /** Mentioned people and email addresses, without the connected person. */
  people: string[];
  /** Everybody else Confluence lists on the page. Missing when nobody asked, without a page, and when it could not be read. */
  authors?: string[];
  needs: Need[];
}
export interface Survey {
  /** The folder that was looked at. */
  folder: string;
  limits: typeof LIMITS;
  counts: Partial<Record<Need, number>>;
  /** Those with the first needs come first. */
  pages: SurveyPage[];
  similarTitles: string[][];
  sameText: string[][];
  /** Folders, and pages with others under them, that hold only one page. */
  singles: { folder: string; isPage: boolean; only: string }[];
  /** Folders in Confluence with nothing in them, by title. */
  emptyFolders: string[];
  /** Only when Confluence was asked who is listed on the pages. */
  authors?: SurveyAuthors;
}
export interface SurveyAuthors {
  /** How many pages Galley asked about. */
  asked: number;
  /** Everybody but the connected person, those on the most pages first. */
  people: { name: string; isApp: boolean; pages: number }[];
  unread: { path: string; reason: string }[];
}
interface Source {
  path: string;
  title: string;
  markdown: string | null;
  link: PageLink | undefined;
}

/** Facts about every page, from what is on this computer. Only with `waiting` it asks Confluence who is listed on each. In a folder with a synced space, it looks at that space. */
export async function survey(folder: string, now = new Date(), waiting?: Waiting): Promise<Survey> {
  const opened = await DocStore.open(folder);
  const mirror = await mirrorAbove(opened.root);
  const store = mirror && isWithin(mirror.folder, opened.root) ? await DocStore.open(mirror.folder) : opened;
  const isInMirror = mirror !== null && (store.root === mirror.folder || isWithin(store.root, mirror.folder));
  const sources = await readSources(store);
  const facts = new Map(sources.map(({ path, markdown }) => [path, pageFacts(path, markdown ?? "")]));
  const tree = treeOf(sources.map(({ path }) => path));
  const similarTitles = alike(sources, ({ title }) => titleKey(title));
  const sameText = alike(sources, ({ path }) => facts.get(path)!.print);
  const record = isInMirror ? mirror.record : null;
  const context: Context = {
    store,
    docsRoot: isInMirror ? mirror.root : store.root,
    links: new PageLinks(store.root),
    nodes: new Map(record?.nodes.map((node) => [node.id, node])),
    home: sources.find(({ link }) => record?.homeId && link?.pageId === record.homeId)?.path ?? null,
    accountId: record?.accountId ?? "",
    pageIds: new Set(sources.flatMap(({ link }) => (link ? [link.pageId] : []))),
    ownEmails: new Set((await listAccounts()).map(({ email }) => email.toLowerCase())),
    isSame: { title: new Set(similarTitles.flat()), text: new Set(sameText.flat()) },
    paths: new Set(sources.map(({ path }) => path)),
    tree,
    oldest: new Date(now.getTime() - LIMITS.oldDays * 86_400_000).toISOString().slice(0, 10),
  };
  const linked = sources.flatMap(({ path, link }) => (link ? [{ path, link }] : []));
  const listed = waiting ? await readAuthors(linked.map(({ link }) => link), waiting) : null;
  const pages: SurveyPage[] = [];
  for (const source of sources) pages.push(await describe(source, facts.get(source.path)!, context, listed));
  const rank = ({ needs }: SurveyPage): string => needs.map((need) => String.fromCharCode(65 + NEEDS.indexOf(need))).join("") || "~";
  pages.sort((a, b) => (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0));
  const nodes = record?.nodes ?? [];
  const parents = new Set(nodes.map(({ parentId }) => parentId));
  return {
    folder: store.root,
    limits: LIMITS,
    counts: Object.fromEntries(NEEDS.map((need) => [need, pages.filter(({ needs }) => needs.includes(need)).length] as const).filter(([, amount]) => amount)),
    pages,
    similarTitles,
    sameText,
    singles: [...tree.children].filter(([place, inside]) => place !== "" && inside.size === 1).map(([place, inside]) => ({ folder: place, isPage: tree.pages.has(place), only: tree.pages.get([...inside][0]!) ?? [...inside][0]! })),
    emptyFolders: nodes.filter(({ kind, id }) => kind === "folder" && !parents.has(id)).map(({ title }) => title),
    ...(listed ? { authors: summarize(linked, listed) } : {}),
  };
}

function summarize(linked: { path: string; link: PageLink }[], listed: ReadonlyMap<string, Authors>): SurveyAuthors {
  const people = new Map<string, SurveyAuthors["people"][number]>();
  for (const authors of listed.values()) {
    if ("reason" in authors) continue;
    for (const { accountId, name, isApp } of authors.people) people.set(accountId, { name, isApp, pages: (people.get(accountId)?.pages ?? 0) + 1 });
  }
  return {
    asked: listed.size,
    people: [...people.values()].sort((a, b) => b.pages - a.pages || a.name.localeCompare(b.name)),
    unread: linked.flatMap(({ path, link }) => {
      const authors = listed.get(pageKey(link))!;
      return "reason" in authors ? [{ path, reason: authors.reason }] : [];
    }),
  };
}

async function readSources(store: DocStore): Promise<Source[]> {
  const links = await new PageLinks(store.root).all();
  return Promise.all(
    (await store.list()).map(async ({ path, title }) => {
      const markdown = await store.readFile(path).then((bytes) => bytes.toString("utf8"), (error: unknown) => {
        if (error instanceof StoreError) return null; // Said on its line in the survey.
        throw error;
      });
      return { path, title, markdown, link: links[path] };
    }),
  );
}

interface Tree {
  /** What is right under each folder, by folder. "" is the top. */
  children: ReadonlyMap<string, ReadonlySet<string>>;
  /** The doc that stands for a folder, or that has no folder yet. */
  pages: ReadonlyMap<string, string>;
}

function treeOf(paths: string[]): Tree {
  const pages = new Map(paths.map((path) => [folderOf(path), path]));
  const children = new Map<string, Set<string>>();
  for (const start of pages.keys()) {
    for (let place = start; place !== ""; ) {
      const above = parentOf(place);
      children.set(above, (children.get(above) ?? new Set()).add(place));
      place = above;
    }
  }
  return { children, pages };
}

interface Context {
  store: DocStore;
  links: PageLinks;
  /** The folder that holds the synced one, which its docs may link to. */
  docsRoot: string;
  nodes: ReadonlyMap<string, MirrorRecord["nodes"][number]>;
  /** The doc of the home page. */
  home: string | null;
  accountId: string;
  pageIds: ReadonlySet<string>;
  ownEmails: ReadonlySet<string>;
  isSame: { title: ReadonlySet<string>; text: ReadonlySet<string> };
  paths: ReadonlySet<string>;
  tree: Tree;
  /** A day before this one is old. */
  oldest: string;
}

async function describe({ path, title, markdown, link }: Source, facts: PageFacts, context: Context, listed: ReadonlyMap<string, Authors> | null): Promise<SurveyPage> {
  const { store, tree, isSame, oldest } = context;
  const place = folderOf(path);
  const isHome = path === context.home;
  const depth = place === "" ? 0 : place.split("/").length - 1;
  const children = tree.children.get(place)?.size ?? 0;
  const drawio = facts.kept.filter(isDrawioName).length;
  const kept = facts.kept.filter((name) => !isDrawioName(name));
  const brokenLinks: string[] = [];
  for (const href of facts.unsafe) if (!(await isBeside(href, path, context))) brokenLinks.push(href);
  for (const file of facts.files) if (!context.paths.has(file) && (await store.isGone(file))) brokenLinks.push(file);
  const mentioned = link?.lost?.includes("mentions") ? await mentionsIn(link, context) : [];
  const people = [...new Set([...mentioned, ...facts.emails.filter((email) => !context.ownEmails.has(email))])];
  const changedAt = context.nodes.get(link?.pageId ?? "")?.changedAt?.slice(0, 10) ?? null;
  const last = changedAt ?? facts.newestDate;
  // The home page holds everything in a synced space, so its own children are the top.
  const above = parentOf(place);
  const isAtTop = !isHome && (above === "" || (context.home !== null && above === folderOf(context.home)));
  const siblings = tree.children.get(above);
  const isAlone = isAtTop && children === 0 && [...(siblings ?? [])].some((other) => other !== place && tree.children.has(other));
  const answer = link && listed?.get(pageKey(link));
  const authors = answer && "people" in answer ? answer.people.map(({ name }) => name) : null;
  const found: Record<Need, boolean> = {
    "draw.io": drawio > 0,
    "kept-parts": kept.length > 0,
    empty: markdown !== null && facts.content === "empty",
    stub: facts.content === "stub",
    "same-title": isSame.title.has(path),
    "same-text": isSame.text.has(path),
    deep: depth > LIMITS.deepLevels,
    "alone-at-top": isAlone,
    long: (facts.words ?? 0) > LIMITS.longWords,
    old: last !== null && last < oldest,
    "broken-links": brokenLinks.length > 0,
    names: people.length > 0,
    authors: authors !== null && authors.length > 0,
    unreadable: markdown === null || facts.content === "unknown",
  };
  return {
    path,
    title,
    pageId: link?.pageId ?? null,
    url: link?.url || null,
    isHome,
    depth,
    children,
    words: markdown === null ? null : facts.words,
    content: markdown === null ? "unknown" : facts.content,
    drawio,
    drawioFiles: link?.diagrams?.filter(({ file }) => file).length ?? 0,
    kept,
    brokenLinks,
    linksElsewhere: link ? facts.web.filter((href) => isElsewhere(href, link.site, context.pageIds)) : [],
    changedAt,
    newestDate: facts.newestDate,
    people,
    ...(authors ? { authors } : {}),
    needs: NEEDS.filter((need) => found[need]),
  };
}

const parentOf = (place: string): string => (posix.dirname(place) === "." ? "" : posix.dirname(place));

/** True for a link from a synced doc to a file next to the synced folder. */
async function isBeside(href: string, path: string, { store, docsRoot }: Context): Promise<boolean> {
  if (/^[a-z][a-z0-9+.-]*:|^\/\/|\\|%(?![\da-f]{2})/i.test(href)) return false;
  const file = resolve(store.root, posix.dirname(path), decodeURI(href.split(/[?#]/)[0] ?? ""));
  return isWithin(file, docsRoot) && lstat(file).then(() => true, () => false);
}

function isElsewhere(href: string, site: string, pageIds: ReadonlySet<string>): boolean {
  if (!URL.canParse(href)) return false;
  const { hostname, pathname, searchParams } = new URL(href);
  const id = /\/pages\/(\d+)(?:\/|$)/.exec(pathname)?.[1] ?? searchParams.get("pageId");
  return hostname === site && Boolean(id) && !pageIds.has(id!);
}

async function mentionsIn(link: PageLink, { links, accountId }: Context): Promise<string[]> {
  const names: string[] = [];
  const visit = ({ type, attrs = {}, content = [] }: AdfNode): void => {
    if (type === "mention" && attrs["id"] !== accountId) names.push(String(attrs["text"] ?? "").replace(/^@/, "").trim() || "someone without a name");
    content.forEach(visit);
  };
  for (const { nodes } of (await links.originals(link))?.blocks ?? []) nodes.forEach(visit);
  return [...new Set(names)];
}

const FILLER = /\b(?:copy of|copy|old|new|draft|final|wip|archived?|deprecated|v\d+(?:\.\d+)*|the|an?|of|and|for|to)\b/g;

/** The same for "Refund policy", "Copy of Refund policies (old)" and "Policy: refunds v2". Other numbers count: "Sprint 12" is not "Sprint 13". */
function titleKey(title: string): string {
  const plain = title.normalize("NFKC").toLowerCase();
  const words = plain.replace(/\(\d\)\s*$/, " ").replace(FILLER, " ").match(/[\p{L}\p{N}]+/gu) ?? [];
  const singular = words.map((word) => (word.length > 4 ? word.replace(/ies$/, "y").replace(/([^s])s$/, "$1") : word));
  return [...new Set(singular)].sort().join(" ") || plain.trim();
}

/** Groups of pages with the same key, each in the order of the list. */
function alike(sources: readonly Source[], keyOf: (source: Source) => string): string[][] {
  const groups = new Map<string, string[]>();
  for (const source of sources) {
    const key = keyOf(source);
    if (!key) continue;
    const group = groups.get(key);
    if (group) group.push(source.path);
    else groups.set(key, [source.path]);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}
