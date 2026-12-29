import type { Doc, Note } from "../../src/core/types";
import { array, extras, request, shape, string, type Check } from "./api";

export type Connection = { connected: false; removed?: string | null } | { connected: true; site: string; personName: string };
export interface PageInfo {
  page: { url: string; isCurrent: boolean } | null;
  suggestedParent: { path: string; pageId: string; spaceId: string } | null;
}

export interface Destination {
  site: string;
  spaceId: string;
  parentId: string;
}

export interface Publication {
  url: string;
  title: string;
  created: boolean;
  isAuthor: boolean;
  personName: string;
  notes: Note[];
}

export interface PushStep {
  action: "create" | "update" | "move" | "delete" | "blocked";
  path: string;
  title: string;
  url: string;
  detail: string;
  notes: string[];
}
export interface PushPlan {
  approval: string;
  steps: PushStep[];
}
export interface PushResult {
  done: PushStep[];
  failed: (PushStep & { reason: string }) | null;
}
export interface ImportedPage {
  path: string;
  title: string;
  result: "created" | "updated" | "unchanged" | "skipped";
  reason: string;
  lost: string[];
}

const boolean = (value: unknown): value is boolean => typeof value === "boolean";
const connected = shape({ connected: boolean, site: string, personName: string });
const connection: Check<Connection> = (value): value is Connection =>
  shape({ connected: boolean })(value) && (!value.connected || connected(value));

export function nullable<T>(check: Check<T>): Check<T | null> {
  return (value): value is T | null => value === null || check(value);
}

export function pageUrl(value: unknown): value is string {
  if (!string(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && url.hostname.endsWith(".atlassian.net") && !url.username && !url.password;
}

const pageInfo = shape<PageInfo>({
  page: nullable(shape({ url: pageUrl, isCurrent: boolean })),
  suggestedParent: nullable(shape({ path: string, pageId: string, spaceId: string })),
});

export function oneOf<T extends string>(...values: T[]): Check<T> {
  return (value): value is T => values.some((item) => item === value);
}
const noUrl = (value: unknown): value is string => value === "";
const stepFields = {
  action: oneOf("create", "update", "move", "delete", "blocked"),
  path: string,
  title: string,
  url: (value: unknown): value is string => noUrl(value) || pageUrl(value),
  detail: string,
  notes: array(string),
};
const steps = array(shape<PushStep>(stepFields));
const importedPage = shape<ImportedPage>({
  path: string,
  title: string,
  result: oneOf("created", "updated", "unchanged", "skipped"),
  reason: string,
  lost: array(string),
});

const publication = shape<Publication>({
  url: pageUrl,
  title: string,
  created: boolean,
  isAuthor: boolean,
  personName: string,
  notes: extras.notes,
});

export const confluence = {
  page: (path: string) => request("confluence/page?path=" + encodeURIComponent(path), pageInfo),
  /** The account for this doc, or without one for the open folder. */
  status: (path?: string) => request("confluence" + (path ? "?path=" + encodeURIComponent(path) : ""), connection),
  connect: (site: string, email: string, token: string) =>
    request("confluence/connect", connection, { site, email, token }),
  /** Without a site, the server only does it when there is just one. */
  disconnect: (site?: string) => request("confluence/disconnect", connection, site ? { site } : {}),
  spaces: (site?: string) =>
    request("confluence/spaces" + (site ? "?site=" + encodeURIComponent(site) : ""), shape({ spaces: array(shape({ id: string, key: string, name: string })) })),
  pages: (spaceId: string, site: string) =>
    request(
      "confluence/pages?" + new URLSearchParams({ space: spaceId, site }),
      shape({ pages: array(shape({ id: string, title: string })) }),
    ),
  /** Null copies the connected person's own space. */
  import: (page: string | null) => request("confluence/import", shape({ pages: array(importedPage) }), { page }),
  pushPlan: (spaceId: string) =>
    request("confluence/push?space=" + encodeURIComponent(spaceId), shape<PushPlan>({ approval: string, steps })),
  /** `approval` is the plan on screen. The server refuses to do anything else. */
  push: (approval: string, pictures: Record<string, Record<number, string>>, spaceId: string) =>
    request(
      "confluence/push",
      shape<PushResult>({ done: steps, failed: nullable(shape<PushStep & { reason: string }>({ ...stepFields, reason: string })) }),
      { approval, pictures, spaceId },
    ),
  /** `baseHash` is the version on screen. The server refuses to publish anything else. */
  publish: (
    { path, hash }: Pick<Doc, "path" | "hash">,
    pictures: Record<number, string>,
    destination?: Destination,
    overwrite?: string,
  ) =>
    request("confluence/publish", publication, {
      path,
      baseHash: hash,
      pictures,
      ...destination,
      ...(overwrite ? { overwrite } : {}),
    }),
};
