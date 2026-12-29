import { type Attachment, type ClassificationLevel, type ConfluenceClient, ConfluenceError, type Label, MAX_FILE_BYTES, type Page, type PageProperty } from "./client.js";
import type { Move } from "./fresh-links.js";
import { inChunks } from "./push.js";

/** What belongs to a page and is not in its body. */
export interface Belongings {
  files: Attachment[];
  /** One for each comment and each answer, with its version. */
  comments: string[];
  properties: PageProperty[];
  labels: Label[];
  /** Its data classification. Null for none. */
  level: ClassificationLevel | null;
}

/** How a page looks. Confluence keeps these as properties. "draft" is what its editor shows. */
const LOOKS = new Map<string, string>([
  ["content-appearance", "the width of the page"],
  ["emoji-title", "the title emoji"],
  ["cover-picture-id", "the cover picture"],
].flatMap(([key, name]) => ["published", "draft"].map((state) => [`${key}-${state}`, name!] as const)));
/** Every page has these, and Confluence sets them by itself. */
const AUTOMATIC = new Set(["editor"]);
const LABELS = "the labels";

export async function readBelongings(client: ConfluenceClient, pageId: string): Promise<Belongings> {
  return {
    files: await client.allAttachments(pageId),
    comments: await commentsOf(client, pageId),
    properties: await client.properties(pageId),
    labels: await client.labels(pageId),
    level: await client.classification(pageId),
  };
}

export async function commentsOf(client: ConfluenceClient, pageId: string): Promise<string[]> {
  const found: string[] = [];
  for (const kind of ["footer", "inline"] as const) {
    let level = await client.comments(kind, pageId);
    while (level.length) {
      found.push(...level.map(({ id, version }) => `${id}@${version}`));
      level = (await inChunks(level, ({ id }) => client.answers(kind, id))).flat();
    }
  }
  return found.sort();
}

/** What a new page does not get, in words. `refused` is what Confluence did not take on an earlier try. */
export function lostBelongings({ files, comments, properties }: Belongings, move: Move, refused: readonly string[]): string[] {
  const older = files.filter(({ version }) => version > 1).map(({ name, version }) => `${name} (${version - 1})`);
  const looks = properties.filter(({ key, value }) => LOOKS.has(key) && movedValue(value, move) === undefined).map(({ key }) => LOOKS.get(key)!);
  const apps = properties.map(({ key }) => key).filter((key) => !LOOKS.has(key) && !AUTOMATIC.has(key));
  const settings = [...new Set([...looks, ...refused])];
  return [
    ...(comments.length ? [`The old page has ${comments.length === 1 ? "1 comment" : `${comments.length} comments`}, counting the answers. The new one starts without them.`] : []),
    ...(older.length ? [`Older versions of these files: ${older.join(", ")}.`] : []),
    ...(settings.length ? [`Confluence does not let Galley copy ${settings.join(", ")}. Set that on the new page yourself.`] : []),
    ...(apps.length ? [`What apps noted on the old page: ${apps.join(", ")}.`] : []),
  ];
}

export const tooLarge = (files: readonly Attachment[]): Attachment[] => files.filter(({ size }) => size !== null && size > MAX_FILE_BYTES);

/** The value for the new page. Undefined when it would still depend on the old one. */
function movedValue(value: unknown, { from, to, files }: Move): unknown {
  let text = JSON.stringify(value) ?? "null";
  for (const [before, after] of files) text = text.replaceAll(before, after);
  text = text.replace(new RegExp(`(attachments/|contentId-)${from.id}(?!\\d)`, "g"), `$1${to.id}`);
  let rest = text;
  for (const file of files.values()) rest = rest.replaceAll(file, "");
  return new RegExp(`(?<!\\d)${from.id}(?!\\d)`).test(rest) ? undefined : (JSON.parse(text) as unknown);
}

/** Thrown with the name of what Confluence did not take. The next plan says that it is lost, and goes on without it. */
export class RefusedError extends Error {
  constructor(
    readonly what: string,
    reason: string,
  ) {
    super(`Confluence did not take ${what} for the new page. ${reason}`);
  }
}

async function trying(what: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error: unknown) {
    // Only an answer that will be the same the next time.
    if (error instanceof ConfluenceError && [400, 403, 404, 405, 413].includes(error.status)) throw new RefusedError(what, error.message);
    throw error;
  }
}

/** Gives the new page the look and the labels of the old one, and reads them back. `check` runs right before each is sent. */
export async function copyBelongings(client: ConfluenceClient, { properties, labels }: Belongings, move: Move, refused: readonly string[], check: () => Promise<void>): Promise<void> {
  const wanted = properties.flatMap(({ key, value }) => {
    const [name, moved] = [LOOKS.get(key), movedValue(value, move)];
    return name && moved !== undefined && !refused.includes(name) ? [{ key, name, value: moved }] : [];
  });
  const isThere = (list: readonly PageProperty[], { key, value }: { key: string; value: unknown }): boolean => list.some((item) => item.key === key && JSON.stringify(item.value) === JSON.stringify(value));
  if (wanted.length) {
    const before = await client.properties(move.to.id);
    for (const item of wanted.filter((item) => !isThere(before, item))) {
      await check();
      await trying(item.name, () => client.setProperty(move.to.id, item.key, item.value, before.find(({ key }) => key === item.key)));
    }
    const after = await client.properties(move.to.id);
    const missing = wanted.find((item) => !isThere(after, item));
    if (missing) throw new RefusedError(missing.name, "It was sent, but is not there.");
  }
  if (!labels.length || refused.includes(LABELS)) return;
  await check();
  await trying(LABELS, () => client.addLabels(move.to.id, labels));
  const there = new Set((await client.labels(move.to.id)).map(({ prefix, name }) => `${prefix}:${name}`));
  if (labels.some(({ prefix, name }) => !there.has(`${prefix}:${name}`))) throw new RefusedError(LABELS, "They were sent, but are not all there.");
}

/** Null when they are the same person. */
export async function otherOwner(client: ConfluenceClient, { ownerId }: Page, me: string): Promise<string | null> {
  if (!ownerId || ownerId === me) return null;
  return (await client.displayName(ownerId)) ?? "Somebody whose name is hidden";
}
