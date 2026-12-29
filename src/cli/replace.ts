import { PageLinks } from "../confluence/links.js";
import { Mirror, mirrorOf, type Session } from "../confluence/mirror.js";
import { Publisher } from "../confluence/publish.js";
import { type CancelPlan, type CancelResult, ReplaceCanceller } from "../confluence/replace-cancel.js";
import { type ReplacePlan, Replacer, type ReplaceResult } from "../confluence/replace.js";
import { siteOfDoc } from "../confluence/sessions.js";
import type { DocStore } from "../server/store.js";
import { openSession, quote } from "./confluence.js";
import { locate, openDocs } from "./locate.js";
import { print, printJson } from "./output.js";

interface ReplaceFlags {
  /** The approval that a plan printed. Without it, nothing changes. */
  apply: string | undefined;
  anyway: boolean;
  changeAuthor?: boolean;
  cancel: boolean;
  site: string | undefined;
  isJson: boolean;
}
interface Place {
  session: Session;
  store: DocStore;
  path: string;
  /** Null when the doc is not in a copy of a space. */
  mirror: Mirror | null;
}

export async function replace(file: string, { apply, anyway, changeAuthor, cancel, site, isJson }: ReplaceFlags): Promise<void> {
  const place = await findPlace(file, site);
  if (cancel) return cancelReplace(file, place, apply, isJson);
  const { session, store, path, mirror } = place;
  const { client, person } = session;
  const links = new PageLinks(store.root);
  const replacer = new Replacer(client, person, session.site, store, links, new Publisher(client, person, session.site, store, links));
  const options = { canDraw: false, isAnyway: anyway, changeAuthor, pictures: new Map() };
  if (apply === undefined) {
    const plan = mirror ? await mirror.replacePlan(path, options, session) : await replacer.plan(path, options);
    return isJson ? printJson(plan) : printPlan(plan, file, anyway);
  }
  const result = mirror ? await mirror.replace(path, apply, options, session) : await replacer.apply(path, apply, options);
  if (result.failed) process.exitCode = 1;
  if (isJson) printJson(result);
  else printResult(result);
}

async function findPlace(file: string, asked: string | undefined): Promise<Place> {
  const { root, path } = locate(file, process.cwd());
  const store = await openDocs(root);
  const session = await openSession(asked, await siteOfDoc(store, path));
  const found = await mirrorOf(await store.locate(path));
  if (!found) return { session, store, path, mirror: null };
  const mirrorStore = await openDocs(found.root);
  return { session, store: mirrorStore, path: found.path, mirror: new Mirror(mirrorStore) };
}

async function cancelReplace(file: string, { session, store, path, mirror }: Place, apply: string | undefined, isJson: boolean): Promise<void> {
  const { client, person, site } = session;
  const links = new PageLinks(store.root);
  const canceller = new ReplaceCanceller(client, person, site, links, new Publisher(client, person, site, store, links));
  if (apply === undefined) {
    const plan = mirror ? await mirror.cancelPlan(path, session) : await canceller.plan(path);
    return isJson ? printJson(plan) : printCancelPlan(plan, file);
  }
  const result: CancelResult = mirror ? await mirror.cancelReplace(path, apply, session) : await canceller.apply(path, apply);
  if (result.failed) process.exitCode = 1;
  if (isJson) printJson(result);
  else print(result.failed ? `Stopped: ${result.failed}` : `Done. The doc keeps its old page: ${result.url}`);
}

function printCancelPlan({ approval, copyTitle, copyUrl, url, blocked }: CancelPlan, file: string): void {
  if (blocked) return print(`BLOCKED: ${blocked}`);
  print(copyUrl ? `- The half-made page "${copyTitle}" goes to Confluence's trash: ${copyUrl}` : "- The half-made page is gone already. Galley forgets about it.");
  print(`- The doc keeps the page it has: ${url}`);
  print(`\nNothing has changed yet. To cancel, run galley replace ${quote(file)} --cancel --apply ${approval}`);
}

function printPlan(plan: ReplacePlan, file: string, isAnyway: boolean): void {
  const { approval, title, url, names, isNeeded, isContinuing, children, lost, linkedFrom, filesUsedBy, newFiles, classification, canCancel, keepsOld, blocked } = plan;
  const command = `galley replace ${quote(file)}${plan.changeAuthor ? " --change-author" : ""}`;
  print(`${title}  (${url})`);
  print(`The new page will be created by ${plan.newAuthor}.`);
  if (plan.changeAuthor) print(`The original page created by ${plan.previousAuthor} will go to your personal space's trash.`);
  if (isContinuing) print("An earlier try stopped halfway. This finishes the same new page.");
  if (canCancel) print(`To drop that page instead: ${command} --cancel`);
  if (names.length) print(`Also listed on it: ${names.join(", ")}.`);
  if (!isNeeded && !isAnyway) return print("Only you are listed on this page, so a new one changes nothing. To see the plan for one all the same, add --anyway.");
  if (blocked) return print(`BLOCKED: ${blocked}`);
  for (const line of lost) print(`- ${line}`);
  if (children.length) print(`- These pages move under the new one: ${children.join(", ")}.`);
  if (newFiles.length) print(`- These files came later, and are copied too: ${newFiles.join(", ")}.`);
  if (classification) print(`- ${classification}`);
  if (linkedFrom.length) print(`- These docs link to the old address until you publish them again: ${linkedFrom.join(", ")}.`);
  if (filesUsedBy.length) print(`- The pages of these docs use files of the old page, and lose them: ${filesUsedBy.join(", ")}.`);
  print(keepsOld ? `- ${keepsOld}` : "- The old page goes to Confluence's trash, after everything is on the new one.");
  print(`\nNothing has changed yet. To do this: ${command} --apply ${approval}${isNeeded ? "" : " --anyway"}`);
}

function printResult({ url, oldUrl, done, isFinished, failed, names }: ReplaceResult): void {
  for (const line of done) print(line);
  if (failed) return print(`Stopped: ${failed}`);
  if (!isFinished) print(`The new page gets its title once no other page has it. The old page is ${oldUrl}. When it is gone or renamed, run this again.`);
  print(`${names.length ? `Listed on the new page besides you: ${names.join(", ")}` : "Only you are listed on the new page"}: ${url}`);
}
