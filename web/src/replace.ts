import { array, request, shape, string } from "./api";
import { nullable, pageUrl, type OriginalPage } from "./confluence";

/** What a fresh page would mean. The words come from the server. See src/confluence/replace.ts. */
export interface ReplacePlan {
  newAuthor: string;
  previousAuthor: string;
  changeAuthor: boolean;
  approval: string;
  path: string;
  title: string;
  url: string;
  names: string[];
  isNeeded: boolean;
  isContinuing: boolean;
  children: string[];
  lost: string[];
  linkedFrom: string[];
  filesUsedBy: string[];
  newFiles: string[];
  classification: string;
  canCancel: boolean;
  keepsOld: string;
  blocked: string;
}
/** What dropping a half-made new page would do. See src/confluence/replace-cancel.ts. */
export interface CancelPlan {
  approval: string;
  path: string;
  /** Both are empty when that page is gone already. */
  copyTitle: string;
  copyUrl: string;
  url: string;
  blocked: string;
}
export interface CancelResult {
  path: string;
  isCancelled: boolean;
  failed: string | null;
  url: string;
}
export interface ReplaceResult {
  path: string;
  title: string;
  url: string;
  oldUrl: string;
  done: string[];
  isFinished: boolean;
  failed: string | null;
  names: string[];
}

const boolean = (value: unknown): value is boolean => typeof value === "boolean";
const maybeUrl = (value: unknown): value is string => value === "" || pageUrl(value);
const strings = array(string);
const plan = shape<ReplacePlan>({
  newAuthor: string,
  previousAuthor: string,
  changeAuthor: boolean,
  approval: string,
  path: string,
  title: string,
  url: maybeUrl,
  names: strings,
  isNeeded: boolean,
  isContinuing: boolean,
  children: strings,
  lost: strings,
  linkedFrom: strings,
  filesUsedBy: strings,
  newFiles: strings,
  classification: string,
  canCancel: boolean,
  keepsOld: string,
  blocked: string,
});
const result = shape<ReplaceResult>({
  path: string,
  title: string,
  url: maybeUrl,
  oldUrl: maybeUrl,
  done: strings,
  isFinished: boolean,
  failed: nullable(string),
  names: strings,
});

const cancelPlan = shape<CancelPlan>({ approval: string, path: string, copyTitle: string, copyUrl: maybeUrl, url: maybeUrl, blocked: string });
const cancelResult = shape<CancelResult>({ path: string, isCancelled: boolean, failed: nullable(string), url: maybeUrl });

/** The review, approval, retries and cancellation all refer to the same page. */
export function replaceApi(path: string, source?: OriginalPage) {
  const endpoint = source ? "confluence/original/replace" : "confluence/replace";
  const target: Record<string, string> = source ? { path, sourceKey: source.key } : { path };
  return {
    cancelPlan: () => request(endpoint + "/cancel?" + new URLSearchParams(target), cancelPlan),
    cancel: (approval: string) => request(endpoint + "/cancel", cancelResult, { ...target, approval }),
    plan: () => request(endpoint + "?" + new URLSearchParams({ ...target, changeAuthor: "true" }), plan),
    /** `approval` is the plan on screen. The server refuses to do anything else. */
    run: ({ approval, isNeeded, changeAuthor }: ReplacePlan, pictures: Record<number, string>, comparison: string) =>
      request(endpoint, result, { ...target, approval, comparison, pictures, ...(!isNeeded ? { anyway: true } : {}), ...(changeAuthor ? { changeAuthor } : {}) }),
  };
}
