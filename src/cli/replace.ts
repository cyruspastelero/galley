import { PageLinks } from "../confluence/links.js";
import { Mirror, mirrorOf } from "../confluence/mirror.js";
import { Publisher } from "../confluence/publish.js";
import { type ReplacePlan, Replacer, type ReplaceResult } from "../confluence/replace.js";
import { siteOfDoc } from "../confluence/sessions.js";
import { DocStore } from "../server/store.js";
import { openSession } from "./confluence.js";
import { locate } from "./locate.js";
import { print, printJson } from "./output.js";

interface ReplaceFlags {
  yes: boolean;
  anyway: boolean;
  site: string | undefined;
  isJson: boolean;
}

/** Without `yes` it only shows what would happen. */
export async function replace(file: string, { yes, anyway, site: asked, isJson }: ReplaceFlags): Promise<void> {
  const { root, path } = locate(file, process.cwd());
  const store = await DocStore.open(root);
  const session = await openSession(asked, await siteOfDoc(store, path));
  const { client, person, site } = session;
  const found = await mirrorOf(await store.locate(path));
  const links = new PageLinks(store.root);
  const mirror = found && new Mirror(await DocStore.open(found.root));
  const replacer = new Replacer(client, person, site, store, links, new Publisher(client, person, site, store, links));
  const options = { canDraw: false, isAnyway: anyway, pictures: new Map() };
  const plan = mirror ? await mirror.replacePlan(found.path, options, session) : await replacer.plan(path, options);
  if (!yes || plan.blocked || (!plan.isNeeded && !anyway)) {
    if (yes && plan.blocked) process.exitCode = 1;
    return isJson ? printJson(plan) : printPlan(plan, file);
  }
  const result = mirror ? await mirror.replace(found.path, plan.approval, options, session) : await replacer.apply(path, plan.approval, options);
  if (result.failed) process.exitCode = 1;
  if (isJson) printJson(result);
  else printResult(result, plan);
}

function printPlan(plan: ReplacePlan, file: string): void {
  const { title, url, names, isNeeded, isContinuing, children, lost, linkedFrom, keepsOld, blocked } = plan;
  print(`${title}  (${url})`);
  if (isContinuing) print("An earlier try stopped halfway. This finishes the same new page.");
  if (names.length) print(`Also listed on it: ${names.join(", ")}.`);
  if (!isNeeded) return print("Only you are listed on this page, so a new one changes nothing. To make one all the same, add --yes --anyway.");
  if (blocked) return print(`BLOCKED: ${blocked}`);
  for (const line of lost) print(`- ${line}`);
  if (children.length) print(`- These pages move under the new one: ${children.join(", ")}.`);
  if (linkedFrom.length) print(`- These docs link to the old address until you publish them again: ${linkedFrom.join(", ")}.`);
  print(keepsOld ? `- ${keepsOld}` : "- The old page goes to Confluence's trash, after everything is on the new one.");
  print(`\nNothing has changed yet. To do this: galley replace ${JSON.stringify(file)} --yes`);
}

function printResult({ url, done, isFinished, failed, names }: ReplaceResult, { keepsOld }: ReplacePlan): void {
  for (const line of done) print(line);
  if (failed) return print(`Stopped: ${failed}`);
  if (!isFinished) print(keepsOld || "The new page gets its title once no other page has it. Run this again then.");
  print(`${names.length ? `Listed on the new page besides you: ${names.join(", ")}` : "Only you are listed on the new page"}: ${url}`);
}
