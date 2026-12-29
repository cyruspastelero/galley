import { lstat, mkdir, realpath } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { describeProgress, type SyncProgress } from "../core/progress.js";
import { Mirror, type MirrorView } from "../confluence/mirror.js";
import { assertSynced, isWithin, mirrorAbove } from "../confluence/mirrors.js";
import { PublishError } from "../confluence/publish.js";
import { siteOfFolder } from "../confluence/sessions.js";
import { openSession, quote, reportPush } from "./confluence.js";
import { count, openDocs } from "./locate.js";
import { print, printJson } from "./output.js";
import { UsageError } from "./usage.js";

interface SyncFlags {
  on: boolean;
  off: boolean;
  site: string | undefined;
  isJson: boolean;
}

/** Copies the reader's personal space the first time, and brings what changed after that. Never sends anything. */
export async function sync(folder: string, { on, off, site, isJson }: SyncFlags): Promise<void> {
  if (on && off) throw new UsageError("Use --on or --off, not both.");
  if (!on && !off) await mkdir(folder, { recursive: true });
  const { root } = await openDocs(folder);
  // From a folder inside, it is still the whole copy that is synced.
  const mirror = new Mirror(await openDocs((await mirrorAbove(root))?.root ?? root), undefined, terminalProgress(isJson));
  const open = async () => openSession(site, await siteOfFolder(root));
  if (off) await mirror.setSynced(false, null);
  else if (on) await mirror.setSynced(true, await open());
  else await mirror.start(await open());
  const view = await mirror.view();
  if (isJson) return printJson({ mirror: view });
  if (view) report(view);
}

/** Whole personal space from the docs root or its mirror. Inside the mirror, only that branch. */
export async function bulkSync(folder: string, flags: { apply: string | undefined; isJson: boolean }): Promise<void> {
  const requested = resolve(folder);
  if (!(await lstat(requested)).isDirectory()) throw new UsageError("Choose the docs folder or a folder in the copy of your personal space.");
  const { root } = await openDocs(folder);
  const found = await mirrorAbove(root);
  if (!found?.record.isReady) throw new PublishError("no-mirror", 'Bulk sync needs a copy of your personal space. Run "galley sync" first.');
  // A parent link can silently change which branch is selected. An alias above the docs root is harmless.
  if (requested !== root) {
    for (let path = dirname(requested); path !== dirname(path); path = dirname(path)) {
      if ((await lstat(path)).isSymbolicLink()) throw new UsageError("Choose the original folder, without going through a folder link.");
      if (await realpath(path) === found.root) break;
    }
  }
  const whole = root === found.root || root === found.folder;
  if (!whole && !isWithin(root, found.folder)) throw new PublishError("local-only", `Choose the docs folder or a folder inside "${found.record.folder}".`);
  assertSynced(found.record);
  const scope = whole ? null : relative(found.folder, root).split(sep).join("/");
  const session = await openSession(undefined, found.record.site);
  const mirror = new Mirror(await openDocs(found.root), undefined, terminalProgress(flags.isJson));
  const options = { spaceId: found.record.spaceId, canDraw: false, scope };
  return reportPush(`galley bulk-sync ${quote(folder)}`, flags, {
    plan: (options) => mirror.plan(options, session),
    apply: (approval, options) => mirror.push(approval, options, new Map(), session),
  }, options);
}

/** Long runs update one line. Redirected output has no control codes, and JSON stays quiet. */
export function terminalProgress(isJson: boolean): (value: SyncProgress | null) => void {
  let last = 0;
  let shown = false;
  return (value) => {
    if (isJson) return;
    if (!value) {
      if (shown && process.stderr.isTTY) process.stderr.write("\r\x1b[2K");
      shown = false;
      return;
    }
    if (value.completed && value.completed !== value.total && Date.now() - last < 250) return;
    last = Date.now();
    shown = true;
    const line = describeProgress(value);
    process.stderr.write(process.stderr.isTTY ? "\r\x1b[2K" + line : line + "\n");
  };
}

function report({ folder, spaceName, isSynced, error, order, changes, conflicts }: MirrorView): void {
  if (!isSynced) return print(`Syncing "${spaceName}" is off. The docs in ${folder} stay as they are. Turn it on with: galley sync --on`);
  print(`${count(order.filter((path) => !path.endsWith("/")).length, "page", "pages")} of "${spaceName}" in ${folder}.`);
  if (error) print(`Not everything arrived: ${error}`);
  for (const { path, title, reason } of conflicts) print(`CONFLICT ${title}  (${path}): ${reason}`);
  if (conflicts.length) print("Nothing in these docs was replaced. Decide in the app which version to keep.");
  for (const { path, title, kind } of changes) print(`${kind.padEnd(8)} ${title}  (${path})`);
  if (changes.length) print("These changes are only here. See what a push would do with: galley push");
}
