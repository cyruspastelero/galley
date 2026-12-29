import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, sep } from "node:path";

const FOLDER = [".galley", "history"] as const;
/** A text is written before the version that names it, perhaps by another process. */
const UNUSED_MS = 60 * 60_000;
/** Far more than Galley writes about one version. */
const MAX_VERSION_BYTES = 32 * 1024;
/** The only names that are ever deleted. */
export const VERSION_FILE = /^[0-9a-z]{13}\.json$/;
export const TEXT_FILE = /^[0-9a-f]{64}\.md$/;
export const TEMPORARY_FILE = /^\.[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/;
export const DOC_FOLDER = /^[0-9a-f]{32}$/;

const hasCode = (error: unknown, code: string): boolean => error instanceof Error && "code" in error && error.code === code;

/** Null when it is not there. A link or a pipe is not something Galley put there. */
async function readPlain(file: string, limit = Infinity): Promise<string | null> {
  try {
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const info = await handle.stat();
      return info.isFile() && info.size <= limit ? await handle.readFile("utf8") : null;
    } finally {
      await handle.close();
    }
  } catch (error: unknown) {
    if (["ENOENT", "ENOTDIR", "ELOOP", "ENXIO"].some((code) => hasCode(error, code))) return null;
    throw error;
  }
}

/** Beside the file, then swapped, so nobody ever reads half of it. */
export async function writeWhole(file: string, text: string): Promise<void> {
  const temporary = join(dirname(file), `.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, text, { flag: "wx", mode: 0o600 });
    await rename(temporary, file);
  } catch (error: unknown) {
    await rm(temporary, { force: true });
    throw error;
  }
}

const isFolder = (path: string): Promise<boolean> => lstat(path).then((info) => info.isDirectory(), () => false);

/**
 * The folder in this history, or null when it, or one it is in, is missing or only a link. A docs folder can come from
 * somebody else, and a link in it could lead anywhere. Asked right before each time something is read, written or deleted.
 */
export async function realFolder(home: string, ...inside: string[]): Promise<string | null> {
  let path = home;
  for (const part of [...FOLDER, ...inside]) {
    path = join(path, part);
    if (!(await isFolder(path))) return null;
  }
  return path;
}

/** True when it belongs to this account and no other one can write there. */
export async function isPrivate(folder: string): Promise<boolean> {
  const user = process.getuid?.();
  if (user === undefined) return false; // This system does not say.
  for (const path of [folder, join(folder, FOLDER[0]), join(folder, ...FOLDER)]) {
    const info = await lstat(path).catch(() => null);
    if (!info?.isDirectory() || info.uid !== user || (info.mode & 0o022) !== 0) return false;
  }
  return true;
}

/** The names in one folder of the history that Galley gave. */
export async function namesIn(pattern: RegExp, home: string, ...inside: string[]): Promise<string[]> {
  const folder = await realFolder(home, ...inside);
  return folder ? (await readdir(folder)).filter((name) => pattern.test(name)).sort() : [];
}

export async function readFrom(name: string, home: string, ...inside: string[]): Promise<string | null> {
  const folder = await realFolder(home, ...inside);
  return folder ? readPlain(join(folder, name), VERSION_FILE.test(name) ? MAX_VERSION_BYTES : Infinity) : null;
}

/**
 * True when this path, or the nearest folder of it that exists, is really in `home`, with every link followed. Both sides
 * are compared as they really are, because a folder such as /tmp can be a link itself.
 */
export async function isReallyIn(home: string, path: string): Promise<boolean> {
  let existing = path;
  while (!(await lstat(existing).then(() => true, () => false))) existing = dirname(existing);
  const [real, base] = await Promise.all([existing, home].map((one) => realpath(one).catch(() => null)));
  return !!real && !!base && (real === base || real.startsWith(base.endsWith(sep) ? base : base + sep));
}

/** `isOld` leaves alone what another process may just have written. */
export async function remove(name: string, home: string, inside: string[], isOld = false): Promise<void> {
  const folder = await realFolder(home, ...inside);
  if (!folder || ![VERSION_FILE, TEXT_FILE, TEMPORARY_FILE].some((pattern) => pattern.test(name))) return;
  const info = await lstat(join(folder, name)).catch(() => null);
  if (info?.isFile() && (!isOld || Date.now() - info.mtimeMs > UNUSED_MS)) await rm(join(folder, name), { force: true });
}

async function makeRealFolder(path: string): Promise<boolean> {
  await mkdir(path, { mode: 0o700 }).catch((error: unknown) => {
    if (!hasCode(error, "EEXIST")) throw error;
  });
  return isFolder(path);
}

/** Each deletion gets a fresh directory. Protect older trash too when nobody has set their own Git rules. */
export async function makeTrashEntry(home: string): Promise<string | null> {
  const local = join(home, ".galley");
  const trash = join(local, "trash");
  if (await realpath(home) !== home || !(await makeRealFolder(local)) || !(await makeRealFolder(trash))) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const entry = await mkdtemp(join(trash, stamp + "-"));
  const ignore = join(trash, ".gitignore");
  try {
    await writeFile(ignore, "*\n", { flag: "wx", mode: 0o600 });
  } catch (error: unknown) {
    if (!hasCode(error, "EEXIST")) throw error;
    // A custom file or link belongs to the user. Ignore this new entry from inside it instead.
    if (!(await lstat(ignore)).isFile() || await readPlain(ignore, 2) !== "*\n") {
      await writeFile(join(entry, ".gitignore"), "*\n", { flag: "wx", mode: 0o600 });
    }
  }
  return entry;
}

/** Makes the folder one part at a time, and refuses a link, which could lead out of the docs folder. */
export async function makeFolder(home: string, ...inside: string[]): Promise<string> {
  let path = home;
  for (const part of [...FOLDER, ...inside]) {
    path = join(path, part);
    if (!(await makeRealFolder(path))) throw new Error(`${path} is not a folder.`);
    if (part !== FOLDER[1]) continue;
    // A folder from a repository can come with other rules, and git would then take copies of the docs.
    if ((await readPlain(join(path, ".gitignore"))) !== "*\n") await writeWhole(join(path, ".gitignore"), "*\n");
  }
  return path;
}
