// Loaded by Vite's dev server only. Changes live in memory until Vite restarts.
import { isConnected, isSitesScene, mockConfluence, setSitesScene } from "./mockConfluence";
import { editThere, mockMirror, moveThere, setScene, type Desk, type Scene } from "./mockMirror";
import { isReplaceScene, setReplaceScene } from "./mockReplace";
import type { IncomingMessage, ServerResponse } from "node:http";
import { type Arrangement, arrangementAfter, folderAround, pathAfter } from "../../src/core/arrange";
import { buildCopy, buildDoc, summarize } from "../../src/core/document";
import { showDrawings } from "../../src/core/dialects/preview";
import { matchDoc, rankResults } from "../../src/core/search";
import { fillTemplate, templates, titleFromPath, todayIso } from "../../src/core/templates";
import type { Doc, DocEvent, DocVersion, Writer } from "../../src/core/types";

const files = new Map<string, Doc>();
let arranged: Arrangement = {};
const listeners = new Set<ServerResponse>();
function notify(type: DocEvent["type"], path: string) {
  for (const response of listeners) response.write("data: " + JSON.stringify({ type, path }) + "\n\n");
}
const versions = new Map<string, { version: DocVersion; markdown: string }[]>();
const WORDS: Record<Writer, string> = { found: "First seen by Galley", disk: "Changed on disk", edited: "Edited in Galley", galley: "Changed by Galley", synced: "Synced from Confluence", restored: "Restored" };
function write(path: string, markdown: string, by: Writer = "disk") {
  const doc = buildDoc(path, markdown, new Date().toISOString());
  const kept = versions.get(path) ?? [];
  const writer = kept.length ? by : "found";
  versions.set(path, [{ version: { id: `v${kept.length}`, time: doc.modifiedAt, by: writer, what: WORDS[writer], size: markdown.length }, markdown }, ...kept]);
  const type = files.has(path) ? "changed" : "added";
  files.set(path, doc);
  notify(type, path);
  return doc;
}

write(
  "Engineering/webhooks.md",
  `# Webhook delivery

{status:green:Approved}  ·  Updated {date:2026-12-14}  ·  Platform team

We send webhooks when an order changes state. This guide covers how to accept a delivery, handle retries, and replay missed events without processing an order twice.

## Delivery guarantees

Every event has a unique \`event_id\`. We deliver events **at least once**, so your endpoint can receive the same event more than once.

> [!NOTE]
> Respond with a **2xx** status within five seconds. Queue the work before you acknowledge the event.

## Retry schedule

If a request times out or returns a server error, we retry it on the following schedule.

| Attempt | Delay | Delivery status |
| --- | --- | --- |
| First delivery | Immediate | {status:blue:Sending} |
| Second delivery | 30 seconds | {status:yellow:Pending} |
| Final delivery | 5 minutes | {status:neutral:Queued} |

## Handling duplicates

Store the event ID alongside the order. Skip the update if that ID already exists.

\`\`\`mermaid
flowchart LR
  A[Receive event] --> B{Seen before?}
  B -->|No| C[Queue work]
  B -->|Yes| D[Return 200]
  C --> D
\`\`\`

## Launch checklist

- [x] Verify the signature on every request.
- [x] Log the event ID.
- [ ] Test a replay against a staging endpoint.

<details><summary>Replay a missed event</summary>

Use the original event ID when you replay a failed delivery.

</details>`,
);
for (const [path, title] of [
  ["Engineering.md", "Engineering"],
  ["Runbooks/index.md", "Runbooks"],
  ["Engineering/api.md", "API conventions"],
  ["Engineering/auth.md", "Authentication"],
  ["Engineering/rate-limits.md", "Rate limits"],
  ["Plans/migration.md", "Database migration"],
  ["Plans/search.md", "Search rollout"],
  ["Runbooks/on-call.md", "On-call handover"],
  ["Runbooks/incident.md", "Incident response"],
  ["README.md", "Team handbook"],
] as const)
  write(path, "# " + title + "\n\n## Next steps\n\n- [ ] Confirm the owner.\n- [ ] Schedule a review.");

write("Plans/checkout-flow.md", "# Checkout flow\n\nWhat happens after a customer pays.\n\n{kept:drawio macro}\n\nThe older version has no picture.\n\n{kept:drawio macro 2}\n");
/** Here the server finds the picture that an import saved. */
const drawing = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="220" font-family="Helvetica" font-size="16" text-anchor="middle"><g fill="none" stroke="#333" stroke-width="2"><rect x="20" y="70" width="180" height="80"/><rect x="360" y="70" width="180" height="80" rx="16"/><rect x="700" y="70" width="180" height="80"/><path d="M200 110h150m-10-6 10 6-10 6M540 110h150m-10-6 10 6-10 6"/></g><text x="110" y="116">Payment taken</text><text x="450" y="116">Stock reserved</text><text x="790" y="116">Parcel booked</text></svg>`;
const withDrawing = (doc: Doc): Doc => ({
  ...doc,
  blocks: doc.blocks.map((block) => ({
    ...block,
    html: showDrawings(block.html, (label) => (label === "Drawio macro" ? { name: "Checkout flow", src: "data:image/svg+xml," + encodeURIComponent(drawing) } : undefined)),
  })),
});

const desk: Desk = {
  files,
  write,
  remove(path) {
    files.delete(path);
    notify("removed", path);
  },
  changed: () => notify("mirror", ""),
};
export const scene = (name: Scene) => setScene(name, desk);
export const elsewhere = (path: string, to: string | null) => moveThere(path, to, desk);
export const edit = (path: string, markdown: string) => editThere(path, markdown, desk);

async function payload(request: IncomingMessage): Promise<Record<string, unknown>> {
  let body = "";
  for await (const chunk of request) body += chunk;
  return body ? JSON.parse(body) : {};
}

async function mutation(request: IncomingMessage, response: ServerResponse, action: string) {
  const data = await payload(request);
  const { path, from, to, markdown, baseHash, template } = data;
  const file = files.get(String(from ?? path));
  if (action === "arrange") {
    const [item, into, order] = [String(data["item"]), String(data["into"]), data["order"] as string[]];
    const target = into + item.slice(folderAround(item).length);
    for (const doc of [...files.values()]) {
      const moved = pathAfter(doc.path, item, target);
      if (moved === doc.path) continue;
      files.delete(doc.path);
      write(moved, doc.markdown);
      notify("removed", doc.path);
    }
    arranged = { ...arrangementAfter(arranged, item, target), [into]: order.map((name) => (name === item ? target : name)) };
    return { path: target };
  }
  if (action === "export") {
    const inside = [...files.keys()].filter((name) => name.startsWith(String(data["folder"])));
    return { path: "/Users/alex/Downloads/" + String(data["folder"]).split("/").at(-2), docs: inside.length, files: 0, leftOut: 0 };
  }
  if (action === "trash" && file) {
    files.delete(file.path);
    notify("removed", file.path);
    return { trashedTo: ".galley/trash/" + file.path };
  }
  if (request.method === "PUT" && file && typeof markdown === "string") {
    if (file.hash === baseHash) return write(file.path, markdown, "edited");
    response.statusCode = 409;
    return { error: "File changed.", current: file };
  }
  if (files.has(String(to ?? path))) {
    response.statusCode = 409;
    return { error: "Choose a different name. That file already exists." };
  }
  if (action === "rename" && file && typeof to === "string") {
    files.delete(file.path);
    notify("removed", file.path);
    return write(to, file.markdown);
  }
  if (action === "doc" && request.method === "POST" && typeof path === "string") {
    response.statusCode = 201;
    const [top, ...under] = fillTemplate(String(template ?? "blank"), path, titleFromPath(path), todayIso()) ?? [];
    for (const page of under) write(page.path, page.markdown);
    if (top) return write(top.path, top.markdown);
  }
  response.statusCode = 400;
  return { error: "Check the file path." };
}

function read(action: string, params: URLSearchParams) {
  if (action === "icons") return { icons: [] };
  if (action === "state") return { name: "Handbook", root: "/workspace/handbook", workspace: "1234567890abcdef12345678", version: "dev", templates };
  const docs = [...files.values()];
  if (action === "tree") return { arranged, docs: docs.map((d) => summarize(d.path, d.markdown, d.modifiedAt)) };
  if (action === "search") {
    const needle = params.get("q")?.trim().toLowerCase();
    if (!needle) return { results: [] };
    docs.sort((a, b) => a.path.localeCompare(b.path));
    return { results: rankResults(docs.map((doc) => matchDoc(doc, doc.markdown, needle)), needle) };
  }
  if (action === "export") return { zip: params.get("folder") };
  const doc = files.get(params.get("path") ?? "");
  if (doc && action === "copy") {
    const target = params.get("target");
    return buildCopy(
      doc.path,
      doc.markdown,
      target === "markdown" || target === "google" ? target : "confluence",
    );
  }
  return doc && withDrawing(doc);
}

async function mockHistory(request: IncomingMessage, response: ServerResponse, action: string, params: URLSearchParams) {
  const data = await payload(request);
  const path = String(data["path"] ?? params.get("path"));
  const kept = versions.get(path) ?? [];
  if (action === "history") return { versions: kept.map(({ version }) => version) };
  const index = kept.findIndex(({ version }) => version.id === (data["id"] ?? params.get("id")));
  const [found, before] = [kept[index], kept[index + 1]];
  if (!found) return;
  if (action === "history/version") return { version: found.version, doc: buildDoc(path, found.markdown, found.version.time), before: before ? buildDoc(path, before.markdown, "").blocks : null };
  const current = files.get(path);
  if (current?.hash === data["baseHash"]) return write(path, found.markdown, "restored");
  response.statusCode = 409;
  return { error: "File changed.", current };
}

async function answer(request: IncomingMessage, response: ServerResponse, url: URL, action: string) {
  if (action === "scene") {
    const name = url.searchParams.get("name");
    if (isReplaceScene(name)) setReplaceScene(name);
    else if (isSitesScene(name)) setSitesScene(name);
    else scene(name as Scene);
    return {};
  }
  if (action.startsWith("history")) return mockHistory(request, response, action, url.searchParams);
  if (action.startsWith("mirror")) return mockMirror(action, await payload(request), isConnected(), desk, response);
  if (action.startsWith("confluence")) return mockConfluence(url, action, await payload(request), desk, response);
  return request.method === "GET" ? read(action, url.searchParams) : mutation(request, response, action);
}

export async function serve(request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url ?? "/", "http://localhost");
  const action = url.pathname.slice(1);
  if (action === "events") {
    response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    response.write(": connected\n\n");
    listeners.add(response);
    response.on("close", () => listeners.delete(response));
    return;
  }
  const data = await answer(request, response, url, action);
  if (!data) response.statusCode = 404;
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify(data ?? { error: "File not found. Choose another document." }));
}
