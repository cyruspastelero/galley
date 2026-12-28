import type { Doc, Note } from "../../src/core/types";
import { array, extras, request, shape, string, type Check } from "./api";

export type Connection = { connected: false } | { connected: true; site: string; personName: string };
export interface PageInfo {
  page: { url: string; isCurrent: boolean } | null;
  suggestedParent: { path: string; pageId: string; spaceId: string } | null;
}

export interface Destination {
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

const boolean = (value: unknown): value is boolean => typeof value === "boolean";
const connected = shape({ connected: boolean, site: string, personName: string });
const connection: Check<Connection> = (value): value is Connection =>
  shape({ connected: boolean })(value) && (!value.connected || connected(value));

function nullable<T>(check: Check<T>): Check<T | null> {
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
  status: () => request("confluence", connection),
  connect: (site: string, email: string, token: string) =>
    request("confluence/connect", connection, { site, email, token }),
  disconnect: () => request("confluence/disconnect", connection, {}),
  spaces: () =>
    request("confluence/spaces", shape({ spaces: array(shape({ id: string, key: string, name: string })) })),
  pages: (spaceId: string) =>
    request(
      "confluence/pages?space=" + encodeURIComponent(spaceId),
      shape({ pages: array(shape({ id: string, title: string })) }),
    ),
  /** `baseHash` is the version on screen. The server refuses to publish anything else. */
  publish: (
    { path, hash }: Pick<Doc, "path" | "hash">,
    pictures: Record<number, string>,
    destination?: Destination,
    overwrite = false,
  ) =>
    request("confluence/publish", publication, {
      path,
      baseHash: hash,
      pictures,
      ...destination,
      ...(overwrite ? { overwrite: true } : {}),
    }),
};
