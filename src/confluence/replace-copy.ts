import { hashText } from "../core/parse.js";
import type { AdfNode } from "./adf.js";
import type { ConfluenceClient, Page } from "./client.js";
import type { Replacement } from "./links.js";

const MESSAGE = "This page is being made. Its text comes in a moment.";

/** A lost create response leaves us with no page id. The marker distinguishes this operation from another such copy. */
export function placeholder(marker: string): string {
  const paragraph = { type: "paragraph", attrs: { localId: marker }, content: [{ type: "text", text: MESSAGE }] };
  return JSON.stringify({ type: "doc", version: 1, content: [paragraph] });
}

/** A version number alone cannot tell whose write succeeded after a timeout. */
export async function isOurCopy(client: ConfluenceClient, page: Page, replacement: Replacement | undefined): Promise<boolean> {
  if (!replacement || page.id === replacement.from || page.title !== replacement.temporary) return false;
  if (replacement.to) {
    if (page.id !== replacement.to) return false;
    if (page.version === 1 || page.version === replacement.confirmed) return true;
    if (page.version !== replacement.pending?.version) return false;
  } else if (!replacement.marker || page.version !== 1) return false;

  const { page: current, body } = await client.body(page.id);
  if (current.id !== page.id || current.authorId !== page.authorId || current.version !== page.version || current.title !== page.title) return false;
  if (replacement.to) return hashText(JSON.stringify(body)) === replacement.pending?.bodyHash;
  const nodes = (body as AdfNode | null)?.content;
  const paragraph = nodes?.[0];
  if (nodes?.length !== 1 || paragraph?.type !== "paragraph" || paragraph.attrs?.["localId"] !== replacement.marker) return false;
  return paragraph.content?.length === 1 && paragraph.content[0]?.type === "text" && paragraph.content[0].text === MESSAGE;
}

/** The old page or its own copy can still hold the title during replacement. A third page must never be disturbed. */
export async function titleConflict(client: ConfluenceClient, title: string, old: Page | null, copy: Page | null): Promise<string> {
  const spaceId = old?.spaceId ?? copy?.spaceId;
  if (!spaceId || title === old?.title || title === copy?.title) return "";
  const holder = await client.pageByTitle(spaceId, title);
  if (!holder || holder.id === old?.id || holder.id === copy?.id) return "";
  return `Another page already has the title "${title}". Choose another title in the doc, then run this again.`;
}

export const otherAuthor = ({ title }: Page): string => `Somebody else made the page called "${title}". Galley cannot use it as your new page.`;
