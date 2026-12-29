import type { ServerResponse } from "node:http";
import type { CancelPlan, CancelResult, ReplacePlan, ReplaceResult } from "./replace";

/** What replacing a page meets in Confluence. Tests and screenshots ask for one by name. */
export type ReplaceScene =
  | "replace-names"
  | "replace-author"
  | "replace-only-you"
  | "replace-blocked"
  | "replace-keeps-old"
  | "replace-continues"
  | "replace-changes"
  | "replace-stops"
  | "replace-busy"
  | "replace-slow";

const site = "https://example.atlassian.net/wiki/pages/";
const keepsOld = `Someone else made this page. The old page stays at ${site}100. Delete or rename it there, then run this again.`;
let scene: ReplaceScene = "replace-names";
let asked = 0;
let lastId = 899;
let isHalfway = false;
export const replacementPending = () => isHalfway;
let release: (() => void) | undefined;

export const isReplaceScene = (name: string | null): name is ReplaceScene => !!name?.startsWith("replace-");
export function setReplaceScene(name: ReplaceScene) {
  scene = name;
  asked = 0;
  isHalfway = name === "replace-continues";
  release?.();
}

function planFor(path: string, title: string, url: string): ReplacePlan {
  const isDone = scene === "replace-only-you";
  return {
    approval: `replace-${scene}-${isHalfway}-${scene === "replace-changes" && asked > 0}`,
    newAuthor: "Sam Reyes",
    previousAuthor: scene === "replace-author" ? "Claude" : "",
    changeAuthor: scene === "replace-author",
    path,
    title,
    url,
    names: isDone ? [] : scene === "replace-changes" && asked > 0 ? ["Claude", "Cursor", "Sam Rivera"] : ["Claude", "Cursor"],
    isNeeded: !isDone,
    isContinuing: isHalfway,
    children: ["API conventions", "Webhook delivery"],
    lost: [
      "The address of the page changes. Links to it from elsewhere lead to the old one.",
      "Comments, likes, watchers, stars, the status, the page history and changes that nobody published yet don't come along. Neither do labels and comments on its files, or things that apps keep with the page.",
    ],
    linkedFrom: ["README.md", "Runbooks/on-call.md"],
    filesUsedBy: isHalfway ? ["Runbooks/on-call.md"] : [],
    newFiles: isHalfway ? ["rates.xlsx"] : [],
    classification: "",
    canCancel: isHalfway,
    keepsOld: scene === "replace-keeps-old" ? keepsOld : "",
    blocked: scene === "replace-blocked" ? "Someone edited this page in Confluence. Bring that version here first, or the new page would miss it." : "",
  };
}

interface Asked {
  path: string;
  title: string;
  url: string;
  data: Record<string, unknown>;
  moved: (url: string) => void;
}
export function mockCancelReplace({ path, title, url, data }: Omit<Asked, "moved">): CancelPlan | CancelResult {
  if (!data.approval) return { approval: "drop-1", path, copyTitle: `${title} (new copy of 100)`, copyUrl: site + lastId, url, blocked: "" };
  isHalfway = false;
  return { path, isCancelled: true, failed: null, url };
}
export async function mockReplace({ path, title, url, data, moved }: Asked, response: ServerResponse): Promise<unknown> {
  const refuse = (code: string, error: string) => {
    response.statusCode = 409;
    return { code, error, url };
  };
  if (!data.approval) return planFor(path, title, url);
  asked += 1;
  if (scene === "replace-busy") return refuse("busy", "This page is already being replaced.");
  const plan = planFor(path, title, url);
  if (plan.approval !== data.approval) return refuse("plan-changed", "Something changed after you saw the plan. Look at the new one, then try again.");
  if (plan.blocked) return refuse("cannot-replace", plan.blocked);
  if (!plan.isNeeded && data.anyway !== true) return refuse("not-needed", "Only you are listed on this page, so a new one changes nothing.");
  if (scene === "replace-slow") await new Promise<void>((done) => (release = done));
  lastId += 1;
  const fresh = site + lastId;
  const result: ReplaceResult = { path, title, url: fresh, oldUrl: url, done: [`Made the new page: ${fresh}`], isFinished: false, failed: null, names: [] };
  if (scene === "replace-stops" && !isHalfway) {
    isHalfway = true;
    return { ...result, failed: "Confluence is not answering. The old page is still whole. Run this again to go on with the same new page." };
  }
  result.done.push("Copied the text, pictures and files, and compared them.", "Moved 2 pages under it.");
  moved(fresh);
  if (scene === "replace-keeps-old") return result;
  result.done.push("Put the old page in Confluence's trash.", `Gave the new page the title "${title}".`);
  setReplaceScene("replace-only-you");
  return { ...result, isFinished: true };
}
