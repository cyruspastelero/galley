import type { ServerResponse } from "node:http";
import type { Doc } from "../../src/core/types";
import { mockCancelReplace, mockReplace } from "./mockReplace";
import { hasMirror, isMirrored, mirrorPage, mirrorPlan, mirrorPush, type Desk } from "./mockMirror";

let connected = false;
export const isConnected = () => connected;
const site = "example.atlassian.net";
const personName = "Alex Morgan";
const spaces = [
  { id: "1", key: "ENG", name: "Engineering" },
  { id: "2", key: "OPS", name: "Operations" },
];
const links = new Map<string, { url: string; hash: string; id: string; spaceId: string }>();
const urlFor = (id: string) => "https://" + site + "/wiki/pages/" + id;
links.set("Engineering.md", { id: "100", spaceId: "1", url: urlFor("100"), hash: "old" });
const edited = new Set(["Engineering.md"]);

function pageInfo(path: string, files: Map<string, Doc>) {
  const link = links.get(path);
  const parts = path.split("/").slice(0, -1);
  let suggestedParent = null;
  while (parts.length && !suggestedParent) {
    const folder = parts.join("/");
    for (const candidate of [folder + ".md", folder + "/index.md"]) {
      const match = links.get(candidate);
      if (match && candidate !== path) {
        suggestedParent = { path: candidate, pageId: match.id, spaceId: match.spaceId };
        break;
      }
    }
    parts.pop();
  }
  return {
    page: link ? { url: link.url, isCurrent: link.hash === files.get(path)?.hash } : null,
    suggestedParent,
  };
}

function publish(data: Record<string, unknown>, files: Map<string, Doc>, response: ServerResponse) {
  const path = String(data.path);
  const file = files.get(path);
  const previous = links.get(path);
  if (!file || !connected) {
    response.statusCode = 400;
    return { error: "Check the file and connection." };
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
  const url = urlFor(id);
  links.set(path, { url, hash: file.hash, id, spaceId: previous?.spaceId ?? String(data.spaceId) });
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
    case "confluence/connect":
      if (typeof data.token !== "string" || data.token.length < 8) {
        response.statusCode = 400;
        return { error: "Check your token and try again." };
      }
      connected = true;
      break;
    case "confluence/disconnect":
      connected = false;
      break;
    case "confluence/spaces":
      return { spaces };
    case "confluence/pages": {
      const pages = [...links]
        .filter(([, link]) => link.spaceId === url.searchParams.get("space"))
        .map(([path, link]) => ({ id: link.id, title: files.get(path)?.title ?? path }));
      return { pages };
    }
    case "confluence/page":
      return isMirrored(path) ? mirrorPage(path, files) : pageInfo(path, files);
    case "confluence/import":
      if (!connected) break;
      return { pages: [{ path: "overview.md", title: "Overview", result: "created", reason: "", lost: ["mentions"] }] };
    case "confluence/push": {
      if (!connected) break;
      if (hasMirror()) return data.approval ? mirrorPush(data.approval, desk, response) : mirrorPlan(files);
      const step = { path: "old.md", title: "Old plan", url: urlFor("300"), detail: "", notes: [] };
      const plan = [
        { ...step, action: "move", path: "a.md", title: "Moved plan", detail: "Archive" },
        { ...step, action: "delete" },
        { ...step, action: "blocked", path: "b.md", title: "Edited plan", detail: "Someone edited this page." },
      ];
      if (!data.approval) return { approval: "plan-1", steps: plan };
      return { done: data.approval === "plan-1" ? plan.slice(0, 2) : [], failed: null };
    }
    case "confluence/replace/cancel":
    case "confluence/replace": {
      if (!connected) break;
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
  if (action === "confluence/import" || action === "confluence/push" || action === "confluence/replace") {
    response.statusCode = 409;
    return { code: "not-connected", error: "Connect to Confluence first." };
  }
  return connected ? { connected, site, personName } : { connected };
}
