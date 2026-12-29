import { mkdir } from "node:fs/promises";
import { Mirror, type MirrorView } from "../confluence/mirror.js";
import { mirrorAbove } from "../confluence/mirrors.js";
import { siteOfFolder } from "../confluence/sessions.js";
import { DocStore } from "../server/store.js";
import { openSession } from "./confluence.js";
import { count } from "./locate.js";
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
  const { root } = await DocStore.open(folder);
  // From a folder inside, it is still the whole copy that is synced.
  const mirror = new Mirror(await DocStore.open((await mirrorAbove(root))?.root ?? root));
  const open = async () => openSession(site, await siteOfFolder(root));
  if (off) await mirror.setSynced(false, null);
  else if (on) await mirror.setSynced(true, await open());
  else await mirror.start(await open());
  const view = await mirror.view();
  if (isJson) return printJson({ mirror: view });
  if (view) report(view);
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
