import type { AdfNode } from "./adf.js";

/** What has to change in the blocks of a page before another page can hold them. */
export interface Move {
  from: { id: string };
  to: { id: string; url: string };
  /** Ids of files on the new page, by their id on the old one. Bodies use these. */
  files: ReadonlyMap<string, string>;
  /** The same for attachment ids, which addresses use. */
  attachments: ReadonlyMap<string, string>;
  /** Names of the files that both pages have. */
  names: ReadonlySet<string>;
}
/** A page that a doc had before. Its addresses can still be in the text of the doc. */
export interface FormerPage {
  id: string;
  attachments: Record<string, string>;
  names: string[];
}

/** Each version of a file is on one page only. */
const VERSION_SETTINGS = ["version", "modificationDate", "cacheVersion", "api"];
const bare = (attachmentId: string): string => attachmentId.replace(/^att-?/, "");
const named = (pageId: string): RegExp => new RegExp(`(?<!\\d)${pageId}(?!\\d)`);

/** Confluence's short address of a page is its number, in base 64 with the smallest byte first. */
function shortForm(pageId: string): string {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(BigInt.asUintN(64, BigInt(pageId)));
  return bytes.toString("base64").replace(/A*=*$/, "").replaceAll("/", "-").replaceAll("+", "_");
}

function decoded(name: string): string[] {
  try {
    return [decodeURIComponent(name), decodeURIComponent(name.replaceAll("+", " "))];
  } catch {
    return [name];
  }
}

const withoutVersions = (url: URL): string => {
  for (const name of VERSION_SETTINGS) url.searchParams.delete(name);
  return url.href;
};

/** The same place on the new page. An address it does not understand stays as it is. */
export function moveAddress(href: string, { from, to, attachments, names }: Move): string {
  const target = new URL(to.url);
  if (!/^(\/(?!\/)|https?:)/i.test(href) || !URL.canParse(href, target)) return href;
  const url = new URL(href, target);
  if (url.hostname !== target.hostname) return href;
  // Without the title, which is another one until the new page is finished.
  const page = target.origin + target.pathname.replace(/(\/pages\/\d+)\/.*$/, "$1") + target.search;

  const [, before = "", owner, slash = "", name = ""] = /^(.*\/download\/(?:attachments|thumbnails)\/)(\d+)(\/)([^/]+)$/.exec(url.pathname) ?? [];
  if (owner === from.id) {
    if (!decoded(name).some((one) => names.has(one))) return href;
    url.pathname = before + to.id + slash + name;
    return withoutVersions(url);
  }
  const [, start = "", content, middle = "", attachment = "", end = ""] = /^(.*\/content\/)(\d+)(\/child\/attachment\/)([^/]+)(.*)$/.exec(url.pathname) ?? [];
  if (content === from.id) {
    const moved = attachments.get(bare(attachment));
    if (!moved) return href;
    url.pathname = `${start}${to.id}${middle}att${moved}${end}`;
    return withoutVersions(url);
  }
  if (/\/viewpageattachments\.action$/.test(url.pathname) && url.searchParams.get("pageId") === from.id) {
    url.searchParams.set("pageId", to.id);
    return url.href;
  }
  const isPage =
    /\/pages\/(\d+)(?:\/|$)/.exec(url.pathname)?.[1] === from.id ||
    (/\/viewpage\.action$/.test(url.pathname) && url.searchParams.get("pageId") === from.id) ||
    /\/x\/([\w-]+)$/.exec(url.pathname)?.[1] === shortForm(from.id);
  if (!isPage) return href;
  const preview = url.searchParams.get("preview");
  if (!preview) return page + url.hash;
  const [, shown = "", file = ""] = /^\/\d+\/([^/]+)\/(.+)$/.exec(preview) ?? [];
  const moved = attachments.get(bare(shown));
  if (!moved) return href;
  const opened = new URL(page);
  opened.searchParams.set("preview", `/${to.id}/${moved}/${file}`);
  return opened.href + url.hash;
}

/** Changes every address in links, cards and pictures from elsewhere. */
export function moveLinks(node: AdfNode, move: Move): AdfNode {
  const { marks, content, attrs } = node;
  const change = (values: Record<string, unknown>, name: string): Record<string, unknown> => (typeof values[name] === "string" ? { ...values, [name]: moveAddress(values[name], move) } : values);
  const hasUrl = attrs && (/Card$/.test(node.type) || attrs["type"] === "external");
  return {
    ...node,
    ...(hasUrl ? { attrs: change(attrs, "url") } : {}),
    ...(marks ? { marks: marks.map((mark) => (mark.type === "link" && mark.attrs ? { ...mark, attrs: change(mark.attrs, "href") } : mark)) } : {}),
    ...(content ? { content: content.map((child) => moveLinks(child, move)) } : {}),
  };
}

/** Addresses that name a page or its files. Macros are looked at elsewhere. */
export function addressesOf(pageId: string, nodes: readonly AdfNode[]): string[] {
  const [byId, byShort] = [named(pageId), new RegExp(`/x/${shortForm(pageId)}(?![\\w-])`)];
  const search = (value: unknown): string[] => {
    if (typeof value === "string") return value.includes("/") && (byId.test(value) || byShort.test(value)) ? [value] : [];
    return typeof value === "object" && value !== null ? Object.values(value).flatMap(search) : [];
  };
  const visit = (node: AdfNode): string[] => [
    ...(/extension$/i.test(node.type) ? [] : search(node.attrs)),
    ...(node.marks ?? []).flatMap(({ attrs }) => search(attrs)),
    ...(node.content ?? []).flatMap(visit),
  ];
  return [...new Set(nodes.flatMap(visit))];
}

/** True when this part of another page shows, or leads to, a file of the page. */
export function usesFilesOf(pageId: string, nodes: readonly AdfNode[]): boolean {
  const isFile = (address: string): boolean => /\/download\/|\/child\/attachment\/|[?&]preview=/.test(address);
  const visit = ({ type, attrs = {}, content = [] }: AdfNode): boolean =>
    attrs["collection"] === `contentId-${pageId}` || (/extension$/i.test(type) && named(pageId).test(JSON.stringify(attrs))) || content.some(visit);
  return nodes.some(visit) || addressesOf(pageId, nodes).some(isFile);
}

/** For a doc whose page was replaced: what its text still says about the page before. */
export function moveFrom({ id, attachments, names }: FormerPage, to: Move["to"]): Move {
  return { from: { id }, to, files: new Map(), attachments: new Map(Object.entries(attachments)), names: new Set(names) };
}
export { bare as bareAttachmentId };
