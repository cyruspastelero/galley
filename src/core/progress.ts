/** A total of zero means that Galley is still finding out how much work there is. */
export interface SyncProgress {
  phase: "listing" | "checking" | "reading" | "saving" | "planning" | "applying" | "pictures";
  completed: number;
  total: number;
  path: string;
}

export const stages: Record<SyncProgress["phase"], string> = {
  listing: "Finding pages",
  checking: "Checking folders",
  reading: "Reading pages",
  saving: "Saving pages",
  planning: "Comparing pages",
  applying: "Sending changes",
  pictures: "Preparing pictures",
};

export function describeProgress({ phase, completed, total }: SyncProgress): string {
  if (!total && completed && phase === "listing") return `${stages[phase]}… ${completed} found`;
  if (!total && completed && phase === "checking") return `${stages[phase]}… ${completed} ${completed === 1 ? "item" : "items"} scanned`;
  return stages[phase] + (total ? ` ${completed} of ${total}` : "…");
}
