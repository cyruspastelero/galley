import { useSyncExternalStore } from "react";
import { markerFor } from "../../src/core/dialect";
import { api, RequestError } from "./api";
import type { OriginalPage } from "./confluence";
import { preparePictures } from "./images";
import { message } from "./model";
import type { Proof } from "./proof";
import { changedMessage, requireCurrent, type Review } from "./review";
import { type CancelPlan, type CancelResult, replaceApi, type ReplacePlan, type ReplaceResult } from "./replace";

export type Phase =
  | { at: "loading" }
  | { at: "plan"; plan: ReplacePlan; hasChanged: boolean }
  | { at: "running"; label: string; isDropping?: boolean }
  | { at: "drop"; plan: CancelPlan; hasChanged: boolean }
  | { at: "dropped"; result: CancelResult }
  | { at: "result"; plan: ReplacePlan; result: ReplaceResult }
  | { at: "error"; text: string; code?: string; /** The answer got lost, so the work may have been done. */ isUnclear: boolean };

/** The server says these before it touches anything. After any other failure nobody knows how far it got. */
const NOTHING_DONE = new Set(["plan-changed", "cannot-replace", "cannot-cancel", "not-needed", "busy", "new-page", "wrong-site", "unsynced", "local-only", "not-connected", "source-changed"]);

const jobs = new Map<string, Job>();
const listeners = new Set<() => void>();
let shown: Job[] = [];
function changed() {
  shown = [...jobs.values()];
  listeners.forEach((listener) => listener());
}

/** Replacing one page. It belongs to the app and not to its dialog, so closing that stops nothing. */
export class Job {
  phase: Phase = { at: "loading" };
  private readonly target: ReturnType<typeof replaceApi>;
  /** The reader said yes, so how it ended has to reach them. */
  hasRun = false;
  constructor(
    readonly path: string,
    readonly title: string,
    private readonly hooks: { proof: Proof; finished: () => void },
    readonly source?: OriginalPage,
  ) {
    this.target = replaceApi(path, source);
  }

  get proof() {
    return this.hooks.proof;
  }

  private to(phase: Phase) {
    this.phase = phase;
    changed();
  }

  load = async (hasChanged = false) => {
    if (this.phase.at === "running") return;
    this.hasRun = hasChanged;
    jobs.set(this.path, this);
    this.to({ at: "loading" });
    try {
      await this.proof.savedDocument();
      this.to({ at: "plan", plan: await this.target.plan(), hasChanged });
    } catch (reason) {
      const isOffline = reason instanceof TypeError;
      const text = isOffline ? "Can’t reach Galley, so there is nothing to show yet. Nothing was changed." : message(reason);
      this.to({ at: "error", text, code: reason instanceof RequestError ? reason.code : undefined, isUnclear: false });
    }
  };

  run = async (plan: ReplacePlan, review: Review) => {
    if (this.phase.at !== "plan" || this.phase.plan !== plan) return;
    this.hasRun = true;
    this.to({ at: "running", label: "Preparing pictures…" });
    let missing = "";
    let isSent = false;
    try {
      requireCurrent(this.proof, review);
      const { assets, hash } = await api.doc(this.path);
      if (hash !== review.hash) {
        await this.proof.refresh();
        throw new RequestError(changedMessage, "plan-changed");
      }
      const { pictures, skipped } = await preparePictures(assets, this.path);
      requireCurrent(this.proof, review);
      missing = skipped.map(markerFor).join(", ");
      this.to({ at: "running", label: "Making the new page…" });
      isSent = true;
      const result = await this.target.run(plan, pictures, review.comparison.approval);
      this.to({ at: "result", plan, result });
    } catch (reason) {
      const code = reason instanceof RequestError ? reason.code : undefined;
      if (code === "plan-changed" || code === "not-needed") {
        this.phase = { at: "loading" };
        return this.load(true);
      }
      const isUnclear = isSent && !(code && NOTHING_DONE.has(code));
      const undrawn = code === "cannot-replace" && missing ? ` Look at ${missing}.` : "";
      this.to({ at: "error", text: (reason instanceof TypeError ? "Can’t reach Galley." : message(reason)) + undrawn, code, isUnclear });
    }
    this.hooks.finished();
  };

  /** Shows what dropping the half-made page would do. */
  askDrop = async (hasChanged = false) => {
    if (this.phase.at === "running") return;
    this.to({ at: "loading" });
    try {
      this.to({ at: "drop", plan: await this.target.cancelPlan(), hasChanged });
    } catch (reason) {
      this.to({ at: "error", text: reason instanceof TypeError ? "Can’t reach Galley. Nothing was changed." : message(reason), code: reason instanceof RequestError ? reason.code : undefined, isUnclear: false });
    }
  };

  drop = async (plan: CancelPlan) => {
    if (this.phase.at !== "drop" || this.phase.plan !== plan) return;
    this.hasRun = true;
    this.to({ at: "running", label: "Dropping the half-made page…", isDropping: true });
    try {
      this.to({ at: "dropped", result: await this.target.cancel(plan.approval) });
    } catch (reason) {
      const code = reason instanceof RequestError ? reason.code : undefined;
      if (code === "plan-changed") {
        this.phase = { at: "loading" };
        return this.askDrop(true);
      }
      this.to({ at: "error", text: reason instanceof TypeError ? "Can’t reach Galley. Check again to see if the page is still there." : message(reason), code, isUnclear: false });
    }
    this.hooks.finished();
  };

  /** Forgets it, unless it still runs. */
  dismiss = () => {
    if (this.phase.at === "running") return;
    if (this.source) this.hooks.finished();
    if (jobs.get(this.path) === this) jobs.delete(this.path);
    changed();
  };
}

/** The work that already runs for this doc or ended unseen, or a new plan. */
export function jobFor(path: string, title: string, hooks: ConstructorParameters<typeof Job>[2], source?: OriginalPage): Job {
  const known = jobs.get(path);
  if (known?.hasRun) return known;
  const job = new Job(path, title, hooks, source);
  void job.load();
  return job;
}

export const useJobs = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => shown,
  );
