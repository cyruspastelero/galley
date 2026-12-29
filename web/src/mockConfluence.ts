import type { ServerResponse } from "node:http";
import type { Doc } from "../../src/core/types";
import { mockCancelReplace, mockReplace } from "./mockReplace";
import { rememberSource, sourceOf, updatedSource } from "./mockOriginal";
import { hasMirror, isMirrored, mirrorPage, mirrorPlan, mirrorPush, type Desk } from "./mockMirror";

const HOME = "example.atlassian.net";
const TEAM = "platform-team.atlassian.net";
/** The one connected last comes first. */
let connected: string[] = [];
export const isConnected = () => connected.length > 0;
const personName = "Alex Morgan";
const spaces = [
  { id: "1", key: "ENG", name: "Engineering" },
  { id: "2", key: "OPS", name: "Operations" },
];
const links = new Map<string, { url: string; hash: string; id: string; spaceId: string; site: string }>();
const urlFor = (id: string, site = HOME) => "https://" + site + "/wiki/pages/" + id;
links.set("Engineering.md", { id: "100", spaceId: "1", url: urlFor("100"), hash: "old", site: HOME });
const edited = new Set(["Engineering.md"]);

const sitesScenes = ["sites-one", "sites-mixed"] as const;
export type SitesScene = (typeof sitesScenes)[number];
export const isSitesScene = (name: unknown): name is SitesScene => sitesScenes.some((item) => item === name);

/** "sites-mixed" is a folder with pages on two connected sites. */
export function setSitesScene(name: SitesScene) {
  const isMixed = name === "sites-mixed";
  connected = isMixed ? [TEAM, HOME] : [HOME];
  if (isMixed) links.set("Runbooks/index.md", { id: "100", spaceId: "1", url: urlFor("100", TEAM), hash: "old", site: TEAM });
  else links.delete("Runbooks/index.md");
}

function siteFor(path: string): string | null {
  if (path ? isMirrored(path) : hasMirror()) return HOME;
  const sites = new Set([...links.values()].map(({ site }) => site));
  return links.get(path)?.site ?? parentFor(path)?.site ?? (sites.size === 1 ? [...sites][0]! : null);
}

/** As strict as the server: with several sites and nothing that says which, there is no default. */
function choose(asked: unknown, path: string, response: ServerResponse): { site?: string; refusal?: object } {
  const site = typeof asked === "string" && asked ? asked : siteFor(path);
  const refuse = (code: string, error: string) => {
    response.statusCode = 409;
    return { refusal: { code, error, ...(code === "needs-site" ? { sites: connected } : {}) } };
  };
  if (!connected.length) return refuse("not-connected", "Connect to Confluence first.");
  if (!site && connected.length > 1) return refuse("needs-site", `You are connected to ${connected.join(" and ")}. Choose which one this is for.`);
  if (site && !connected.includes(site)) return refuse("wrong-site", `This belongs to ${site}. Connect ${site} too.`);
  return { site: site ?? connected[0]! };
}

function parentFor(path: string) {
  const parts = path.split("/").slice(0, -1);
  while (parts.length) {
    const folder = parts.join("/");
    for (const candidate of [folder + ".md", folder + "/index.md"]) {
      const match = links.get(candidate);
      if (match && candidate !== path) return { path: candidate, pageId: match.id, spaceId: match.spaceId, site: match.site };
    }
    parts.pop();
  }
  return null;
}

function pageInfo(path: string, files: Map<string, Doc>) {
  const link = links.get(path);
  return {
    page: link ? { url: link.url, isCurrent: link.hash === files.get(path)?.hash } : null,
    source: sourceOf(files.get(path)),
    suggestedParent: parentFor(path),
  };
}

function compare(path: string, query: URLSearchParams, files: Map<string, Doc>, response: ServerResponse) {
  const doc = files.get(path);
  const source = sourceOf(doc);
  if ((source?.key ?? null) !== query.get("sourceKey")) {
    response.statusCode = 409;
    return { code: "source-changed", error: "The source changed." };
  }
  const { refusal } = choose(source?.site, path, response);
  if (refusal) return refusal;
  const page = source ?? (isMirrored(path) ? mirrorPage(path, files) : pageInfo(path, files)).page;
  if (!doc || !page) {
    response.statusCode = 409;
    return { code: "new-page", error: "This doc has no page in Confluence yet." };
  }
  const after = doc.markdown.replace(/^# [^\n]*\n*/, "");
  const before = page.isCurrent ? after : "## Next steps\n\n- [ ] Confirm the release date.\n- [ ] Check the rollout plan.";
  return {
    before, after, beforeTitle: source?.title ?? doc.title, afterTitle: doc.title,
    version: source?.version ?? 2, url: page.url, notes: [],
    approval: "comparison-" + query.get("mode") + "-" + doc.hash,
  };
}

function publish(data: Record<string, unknown>, files: Map<string, Doc>, response: ServerResponse) {
  const { site = HOME, refusal } = choose(data.site, String(data.path), response);
  if (refusal) return refusal;
  const path = String(data.path);
  const file = files.get(path);
  const previous = links.get(path);
  if (!file) {
    response.statusCode = 400;
    return { error: "Check the file." };
  }
  if (previous && edited.has(path) && data.overwrite !== "100@2") {
    response.statusCode = 409;
    return { code: "edited-in-confluence", url: previous.url, approval: "100@2", error: "Page changed." };
  }
  if (!previous && !data.spaceId) {
    response.statusCode = 409;
    return { code: "needs-space", error: "Choose a space." };
  }
  edited.delete(path);
  const id = previous?.id ?? String(100 + links.size);
  const url = urlFor(id, site);
  links.set(path, { site, url, hash: file.hash, id, spaceId: previous?.spaceId ?? String(data.spaceId) });
  return { url, title: file.title, created: !previous, isAuthor: true, personName, notes: file.notes };
}

export function mockConfluence(
  url: URL,
  action: string,
  data: Record<string, unknown>,
  desk: Desk,
  response: ServerResponse,
) {
  const { files } = desk;
  const path = String(data.path ?? url.searchParams.get("path") ?? "");
  switch (action) {
    case "confluence/imported-folders":
      return { folders: [] };
    case "confluence/connect":
      if (typeof data.token !== "string" || data.token.length < 8) {
        response.statusCode = 400;
        return { error: "Check your token and try again." };
      }
      connected = [String(data.site), ...connected.filter((item) => item !== data.site)];
      return { connected: true, site: data.site, personName, sites: connected };
    case "confluence/disconnect":
      connected = connected.filter((item) => item !== (data.site ?? connected[0]));
      return { connected: false, removed: data.site ?? null };
    case "confluence/sites":
      return { sites: connected, site: siteFor(path) ?? (connected.length === 1 ? connected[0] : null), isFixed: hasMirror() || links.has(path) };
    case "confluence/spaces":
      return choose(url.searchParams.get("site"), "", response).refusal ?? { spaces };
    case "confluence/pages": {
      const { site, refusal } = choose(url.searchParams.get("site"), "", response);
      if (refusal) return refusal;
      const pages = [...links]
        .filter(([, link]) => link.site === site && link.spaceId === url.searchParams.get("space"))
        .map(([path, link]) => ({ id: link.id, title: files.get(path)?.title ?? path }));
      return { pages };
    }
    case "confluence/page":
      return isMirrored(path) ? mirrorPage(path, files) : pageInfo(path, files);
    case "confluence/original/link": {
      const doc = files.get(path);
      const address = typeof data.url === "string" && URL.canParse(data.url) ? new URL(data.url) : undefined;
      const pageId = address?.pathname.match(/\/pages\/(\d+)(?:\/|$)/)?.[1] ?? address?.searchParams.get("pageId");
      const site = address?.host;
      const previous = links.get(path);
      if (!doc || doc.hash !== data.baseHash || sourceOf(doc) || isMirrored(path) || !site || !pageId ||
          (previous && (previous.id !== pageId || previous.site !== site))) {
        response.statusCode = 409;
        return { code: "source-changed", error: "Check the document and page link." };
      }
      const { refusal } = choose(site, path, response);
      if (refusal) return refusal;
      const source = { site, pageId, spaceId: previous?.spaceId ?? "1", url: urlFor(pageId, site), trail: ["Engineering"] };
      const approval = [path, doc.hash, site, pageId].join(":");
      if (data.approval !== undefined) {
        if (data.approval !== approval) {
          response.statusCode = 409;
          return { code: "plan-changed", error: "The page changed. Check it again." };
        }
        rememberSource(doc, source);
      }
      return { ...source, title: doc.title, version: 1, approval };
    }
    case "confluence/compare":
      return compare(path, url.searchParams, files, response);
    case "confluence/import": {
      const { site = HOME, refusal } = choose(typeof data.page === "string" ? new URL(data.page).hostname : data.site, "", response);
      if (refusal) return refusal;
      const doc = files.get("overview.md") ?? desk.write("overview.md", "# Overview\n\nRelease plans for the team.\n");
      rememberSource(doc, { site, pageId: "812", spaceId: "1", url: urlFor("812", site), trail: ["Engineering"] });
      return { pages: [{ path: doc.path, title: doc.title, result: "created", reason: "", lost: ["mentions"] }] };
    }
    case "confluence/original":
    case "confluence/original/replace":
    case "confluence/original/replace/cancel": {
      const doc = files.get(path);
      const source = sourceOf(doc);
      if (!doc || !source || (data.sourceKey ?? url.searchParams.get("sourceKey")) !== source.key) {
        response.statusCode = 409;
        return { code: "source-changed", error: "The source changed." };
      }
      const { refusal } = choose(source.site, path, response);
      if (refusal) return refusal;
      if (action === "confluence/original") {
        updatedSource(doc, source.url);
        return { url: source.url, title: doc.title, created: false, isAuthor: true, personName, notes: doc.notes };
      }
      if (source.spaceId !== "personal") {
        response.statusCode = 409;
        return { code: "cannot-replace", error: "Only pages in your personal space can be replaced." };
      }
      const request = { path, title: source.title, url: source.url, data };
      if (action.endsWith("/cancel")) return mockCancelReplace(request);
      return mockReplace({ ...request, moved: (url) => updatedSource(doc, url) }, response);
    }
    case "confluence/push": {
      const { site, refusal } = choose(data.site ?? url.searchParams.get("site"), "", response);
      if (refusal) return refusal;
      if (hasMirror()) return data.approval ? mirrorPush(data.approval, desk, response) : { ...mirrorPlan(files), site, leftOut: [] };
      const others = [...links].filter(([, link]) => link.site !== site);
      const leftOut = others.map(([path, link]) => ({ path, title: files.get(path)?.title ?? path, site: link.site }));
      const step = { path: "old.md", title: "Old plan", url: urlFor("300"), detail: "", notes: [] };
      const plan = [
        { ...step, action: "move", path: "a.md", title: "Moved plan", detail: "Archive" },
        { ...step, action: "delete" },
        { ...step, action: "blocked", path: "b.md", title: "Edited plan", detail: "Someone edited this page." },
      ];
      if (!data.approval) return { approval: "plan-1", site, steps: plan, leftOut };
      return { done: data.approval === "plan-1" ? plan.slice(0, 2) : [], failed: null };
    }
    case "confluence/replace/cancel":
    case "confluence/replace": {
      if (!isConnected()) break;
      const page = (isMirrored(path) ? mirrorPage(path, files) : pageInfo(path, files)).page;
      if (!page) {
        response.statusCode = 409;
        return { code: "new-page", error: "This doc has no page in Confluence yet." };
      }
      if (action === "confluence/replace/cancel") return mockCancelReplace({ path, title: files.get(path)!.title, url: page.url, data });
      const moved = (url: string) => {
        const link = links.get(path);
        if (link) links.set(path, { ...link, url, id: url.split("/").pop()!, hash: files.get(path)!.hash });
      };
      return mockReplace({ path, title: files.get(path)!.title, url: page.url, data, moved }, response);
    }
    case "confluence/publish":
      if (hasMirror() && !isMirrored(path)) {
        response.statusCode = 409;
        return { code: "local-only", error: "This doc is in My docs. Add it to Confluence first." };
      }
      return publish(data, files, response);
  }
  if (action === "confluence/replace") {
    response.statusCode = 409;
    return { code: "not-connected", error: "Connect to Confluence first." };
  }
  const wanted = url.searchParams.get("site") ?? siteFor(path);
  if (!wanted && connected.length > 1) return { connected: false, needsSite: true, sites: connected };
  const site = wanted ?? connected[0];
  if (site && connected.includes(site)) return { connected: true, site, personName, sites: connected };
  return { connected: false, ...(isConnected() ? { wanted } : {}), sites: connected };
}
