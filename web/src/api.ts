import type {
  Asset,
  Block,
  CopyResult,
  CopyTarget,
  Doc,
  DocEvent,
  DocSummary,
  Heading,
  Note,
  SearchResult,
  Template,
} from "../../src/core/types";
import type { Arrangement } from "../../src/core/arrange";
import { isLine, isLiveEdit, MAX_LIVE_EDITS } from "../../src/core/live";
import { stages, type SyncProgress } from "../../src/core/progress";
import type { IconFile } from "../../src/sketch/own-icons";
import { accessKey, unlockAssets, unlockFiles, withKey } from "./access";

export interface State {
  name: string;
  root: string;
  workspace?: string;
  version: string;
  templates: Template[];
}

export type Check<T> = (value: unknown) => value is T;
export const string = (v: unknown): v is string => typeof v === "string";
export const number = (v: unknown): v is number => Number.isFinite(v);
const boolean = (v: unknown): v is boolean => typeof v === "boolean";
export function array<T>(check: Check<T>) {
  return (v: unknown): v is T[] => Array.isArray(v) && v.every(check);
}
export function shape<T>(fields: { [K in keyof T]: Check<T[K]> }): Check<T> {
  return (v): v is T =>
    typeof v === "object" &&
    v !== null &&
    (Object.keys(fields) as (keyof T)[]).every((k) => fields[k]((v as Partial<T>)[k]));
}
const arrangement = (v: unknown): v is Arrangement => typeof v === "object" && v !== null && Object.values(v).every(array(string));
const summary = {
  path: string,
  title: string,
  modifiedAt: string,
  status: (v: unknown): v is string | null => v === null || string(v),
};
export const extras = {
  assets: array(
    shape<Asset>({
      index: number,
      kind: (v): v is Asset["kind"] => v === "diagram" || v === "image",
      label: string,
      src: string,
      code: string,
    }),
  ),
  notes: array(
    shape<Note>({
      level: (v): v is Note["level"] => v === "info" || v === "warning",
      message: string,
      line: number,
    }),
  ),
};
export const blockCheck = shape<Block>({
  key: string, html: string, line: number,
  end: (v): v is number | undefined => v === undefined || isLine(v),
  targets: (v): v is string[] | undefined => v === undefined || array(string)(v),
});
export const documentCheck = shape<Doc>({
  ...summary,
  ...extras,
  markdown: string,
  hash: string,
  words: number,
  blocks: array(blockCheck),
  headings: array(shape<Heading>({ level: number, text: string, slug: string })),
});
const count = (value: unknown): value is number => number(value) && Number.isSafeInteger(value) && value >= 0;
const progressCheck = shape<SyncProgress>({
  phase: (value): value is SyncProgress["phase"] => string(value) && Object.hasOwn(stages, value),
  completed: count,
  total: count,
  path: string,
});
const eventCheck = shape<DocEvent>({
  type: (v): v is DocEvent["type"] => v === "added" || v === "changed" || v === "removed" ||
    v === "mirror" || v === "history" || v === "progress" || v === "activity",
  path: string,
  activity: (v): v is DocEvent["activity"] => v === undefined ||
    (Array.isArray(v) && v.length <= MAX_LIVE_EDITS && v.every(isLiveEdit)),
  message: (v): v is string | undefined => v === undefined || string(v),
  progress: (v): v is DocEvent["progress"] => v === undefined || v === null || (progressCheck(v) &&
    (v.completed <= v.total || (v.total === 0 && (v.phase === "listing" || v.phase === "checking")))),
});

export class Conflict extends Error {
  constructor(public current: Doc) {
    super("The file changed on disk.");
  }
}

export class RequestError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly url?: string,
    readonly approval?: string,
  ) {
    super(message);
  }
}

// The key can change when Galley restarts. A tab's folder stays the same until the tab reloads.
let openedRoot: string | undefined;

export async function request<T>(
  url: string, check: Check<T>, body?: object, method = "POST", signal?: AbortSignal,
  readStream?: (response: Response) => Promise<unknown>,
) {
  const headers: Record<string, string> = { "x-galley": accessKey() };
  if (readStream) headers.Accept = "application/x-ndjson";
  if (openedRoot !== undefined) headers["x-galley-root"] = encodeURIComponent(openedRoot);
  const response = await fetch(
    endpoint + url,
    body
      ? {
          method,
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : { cache: "no-store", headers, signal },
  );
  const data: unknown = readStream && response.ok && response.headers.get("content-type")?.split(";")[0] === "application/x-ndjson"
    ? await readStream(response) : await response.json();
  if (response.status === 409 && shape({ current: documentCheck })(data)) throw new Conflict(unlockFiles(data.current));
  if (!response.ok) {
    throw new RequestError(
      shape({ error: string })(data) ? data.error : "Request failed. Try again.",
      shape({ code: string })(data) ? data.code : undefined,
      shape({ url: string })(data) ? data.url : undefined,
      shape({ approval: string })(data) ? data.approval : undefined,
    );
  }
  if (!check(data)) throw new Error("Unexpected server response. Check the Galley version.");
  return data;
}

export async function requestDoc(url: string, body?: object, method?: string) {
  return unlockFiles(await request(url, documentCheck, body, method));
}

export const api = {
  state: async () => {
    const info = await request(
      "state",
      shape<State>({
        name: string,
        root: string,
        workspace: (v): v is string | undefined => v === undefined || (string(v) && /^[0-9a-f]{24}$/.test(v)),
        version: string,
        templates: array(shape<Template>({ id: string, name: string, description: string, pages: number })),
      }),
    );
    const workspace = new URLSearchParams(location.search).get("workspace");
    if (workspace !== null && workspace !== info.workspace) throw new RequestError("This link belongs to a different folder.", "wrong-root");
    openedRoot ??= info.root;
    if (info.root !== openedRoot) throw new RequestError("This address now opens another folder.", "wrong-root");
    return info;
  },
  icons: (doc: string) =>
    request("icons?doc=" + encodeURIComponent(doc), shape({ icons: array(shape<IconFile>({ name: string, source: string })) })),
  tree: () => request("tree", shape({ docs: array(shape<DocSummary>(summary)), arranged: arrangement })),
  arrange: (item: string, into: string, order: string[]) => request("arrange", shape({ path: string }), { item, into, order }),
  doc: (path: string) => requestDoc("doc?path=" + encodeURIComponent(path)),
  save: (path: string, markdown: string, baseHash: string) =>
    requestDoc("doc", { path, markdown, baseHash }, "PUT"),
  create: (path: string, template?: string) => requestDoc("doc", { path, template }),
  rename: (from: string, to: string) => requestDoc("rename", { from, to }),
  trash: (path: string) => request("trash", shape({ trashedTo: string }), { path }),
  search: (query: string) =>
    request(
      "search?q=" + encodeURIComponent(query),
      shape({
        results: array(
          shape<SearchResult>({
            path: string,
            title: string,
            matches: array(shape({ line: number, text: string })),
          }),
        ),
      }),
    ),
  copy: (path: string, target: CopyTarget) =>
    request(
      "copy?" + new URLSearchParams({ path, target }),
      shape<CopyResult>({ html: string, text: string, isFormatted: boolean, ...extras }),
    ).then((result) => ({ ...result, assets: unlockAssets(result.assets) })),
};

export const exportApi = {
  /** `leftOut` counts files that docs name but that are not in the export. */
  zip: async (folder: string) => {
    const headers: Record<string, string> = { "x-galley": accessKey() };
    if (openedRoot !== undefined) headers["x-galley-root"] = encodeURIComponent(openedRoot);
    const response = await fetch(endpoint + "export?folder=" + encodeURIComponent(folder), { cache: "no-store", headers });
    if (!response.ok) {
      const data: unknown = await response.json();
      throw new RequestError(shape({ error: string })(data) ? data.error : "Request failed. Try again.");
    }
    return { file: await response.blob(), leftOut: Number(response.headers.get("x-galley-left-out") ?? 0) };
  },
  /** Galley writes it, because a page in the browser cannot make a folder. */
  folder: (folder: string) => request("export", shape({ path: string, docs: number, files: number, leftOut: number }), { folder }),
};

export function connect(sync: (event?: DocEvent) => Promise<void>, offline: (value: boolean) => void, workspace?: string) {
  let stream: EventSource;
  let timer: number | undefined;
  let delay = 800;
  let stopped = false;
  function retry(current: EventSource) {
    if (stopped || current !== stream || timer !== undefined) return;
    stream.close();
    offline(true);
    timer = window.setTimeout(start, delay);
    delay = Math.min(15000, delay * 2);
  }
  function start() {
    timer = undefined;
    const url = withKey(endpoint + "events") + (workspace ? "&workspace=" + encodeURIComponent(workspace) : "");
    const current = new EventSource(url);
    stream = current;
    const failed = () => retry(current);
    stream.onerror = failed;
    stream.onopen = () => {
      sync().then(() => {
        if (stopped || stream !== current || timer !== undefined) return;
        delay = 800;
        offline(false);
      }, failed);
    };
    stream.onmessage = (event) => {
      if (stopped || stream !== current || timer !== undefined) return;
      try {
        const data: unknown = JSON.parse(event.data);
        if (!eventCheck(data)) return;
        if (data.type === "activity" && (!workspace || data.path !== "" || !data.activity)) return;
        void sync(data).catch(failed);
      } catch {
        failed();
      }
    };
  }
  start();
  return () => {
    stopped = true;
    clearTimeout(timer);
    stream.close();
  };
}

const endpoint = import.meta.env.DEV && new URLSearchParams(location.search).has("mock") ? "/__mock/" : "/api/";
