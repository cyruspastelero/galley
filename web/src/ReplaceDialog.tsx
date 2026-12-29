import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ExternalLink } from "lucide-react";
import { pageUrl } from "./confluence";
import { Dialog } from "./Dialogs";
import { link } from "./model";
import { SourceLocation } from "./Original";
import type { CancelPlan, CancelResult, ReplacePlan, ReplaceResult } from "./replace";
import type { Job } from "./replacing";
import type { Review } from "./review";
import { ReviewChanges } from "./ReviewChanges";

const listOf = (names: string[]) => new Intl.ListFormat("en-GB").format(names);

function PageLink({ url, children }: { url: string; children: ReactNode }) {
  if (!pageUrl(url)) return null;
  return (
    <a href={url} target="_blank" rel="noreferrer">
      {children} <ExternalLink />
    </a>
  );
}

/** The server writes addresses into its sentences. */
function Sentence({ text }: { text: string }) {
  return text.split(/(https:\/\/[^\s]+[^\s.,])/).map((part, index) =>
    pageUrl(part) ? (
      <a key={index} href={part} target="_blank" rel="noreferrer">
        {part.replace("https://", "")}
      </a>
    ) : (
      part
    ),
  );
}

const TIME_TO_READ = 500;

/** Starts something that cannot be taken back, so a double click or a held key does not count as a yes. */
function ConfirmButton({ children, className, confirm, disabled }: { children: ReactNode; className: string; confirm: () => void; disabled?: boolean }) {
  const since = useRef(performance.now());
  return (
    <button
      type="button"
      disabled={disabled}
      className={className}
      onKeyDown={(event) => event.repeat && event.preventDefault()}
      onClick={(event) => {
        if (event.detail <= 1 && performance.now() - since.current >= TIME_TO_READ) confirm();
      }}
    >
      {children}
    </button>
  );
}

interface Docs {
  titleOf: (path: string) => string;
  /** Closes the dialog on the way to another doc. */
  close: () => void;
}
function DocLinks({ paths, titleOf, close }: Docs & { paths: string[] }) {
  return (
    <ul>
      {paths.map((path) => (
        <li key={path}>
          <a href={link(path)} onClick={close}>
            {titleOf(path)}
          </a>
        </li>
      ))}
    </ul>
  );
}

function Consequences({ plan, titleOf, close }: Docs & { plan: ReplacePlan }) {
  const { children, lost, linkedFrom, filesUsedBy, newFiles, classification, keepsOld, isContinuing } = plan;
  return (
    <div className="steps">
      <h3>What happens</h3>
      <ul>
        <li>{isContinuing ? "Galley finishes the new page it started." : "Galley makes a new page with the same text, pictures and files, and compares the two."}</li>
        {children.length > 0 && (
          <li>
            {children.length === 1 ? "The page under it moves" : `The ${children.length} pages under it move`} to the new page:
            <small>{listOf(children)}</small>
          </li>
        )}
        {newFiles.length > 0 && (
          <li>
            Files that came to the old page later are copied too:
            <small>{listOf(newFiles)}</small>
          </li>
        )}
        {classification && <li>{classification}</li>}
        <li>{keepsOld ? <Sentence text={keepsOld} /> : "After that, the old page goes to Confluence’s trash."}</li>
      </ul>
      {lost.length > 0 && (
        <>
          <h3>What is lost</h3>
          <ul>
            {lost.map((line) => (
              <li key={line}>
                <Sentence text={line} />
              </li>
            ))}
          </ul>
        </>
      )}
      {filesUsedBy.length > 0 && (
        <>
          <h3>Docs whose pages use files of the old page, and lose them</h3>
          <DocLinks paths={filesUsedBy} titleOf={titleOf} close={close} />
        </>
      )}
      {linkedFrom.length > 0 && (
        <>
          <h3>Docs that link to the old address until you publish them again</h3>
          <DocLinks paths={linkedFrom} titleOf={titleOf} close={close} />
        </>
      )}
    </div>
  );
}

function Listed({ plan: { names, isContinuing, title } }: { plan: ReplacePlan }) {
  return (
    <>
      {isContinuing && <p>An earlier try stopped halfway. Galley goes on with the same new page.</p>}
      {names.length > 0 && (
        <p>
          <strong>{listOf(names)}</strong> {names.length === 1 ? "is" : "are"} also listed on “{title}”. Confluence never takes a name off a page, but a new page starts with only
          yours.
        </p>
      )}
    </>
  );
}

function PlanView({ job, plan, hasChanged, ...docs }: Docs & { job: Job; plan: ReplacePlan; hasChanged: boolean }) {
  const [isWanted, want] = useState(false);
  const [agreed, agree] = useState(false);
  const [review, reviewed] = useState<Review>();
  const isAsking = plan.isNeeded || isWanted;
  const introduction = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (review) introduction.current?.focus();
  }, [review]);
  if (isAsking && !plan.blocked && !review) {
    return (
      <ReviewChanges
        proof={job.proof}
        mode="replace"
        person={plan.newAuthor}
        source={job.source}
        reloaded={hasChanged}
        drop={plan.canCancel ? () => void job.askDrop() : undefined}
        close={docs.close}
        accept={reviewed}
      />
    );
  }
  return (
    <>
      {hasChanged && <p role="alert">Something changed after you saw the plan, so nothing was done. This is the plan now.</p>}
      {job.source && <SourceLocation source={job.source} />}
      <Listed plan={plan} />
      <p ref={introduction} tabIndex={-1}>Update keeps the current page and its history. Replace creates a new page as <strong>{plan.newAuthor}</strong>.</p>
      {!plan.isNeeded && <p>Only you are listed on this page. A new one would not change that.</p>}
      {plan.blocked && isAsking && (
        <p role="alert">
          <Sentence text={plan.blocked} />
        </p>
      )}
      {!plan.blocked && isAsking && <Consequences plan={plan} {...docs} />}
      {plan.blocked && isAsking && <PageLink url={plan.url}>Open the page</PageLink>}
      {plan.canCancel && (
        <p>
          <button className="drop" onClick={() => void job.askDrop()}>
            Drop the half-made page…
          </button>
        </p>
      )}
      {plan.changeAuthor && !plan.blocked && (
        <label className="author-change">
          <input type="checkbox" checked={agreed} onChange={(event) => agree(event.target.checked)} />
          Move the original page created by {plan.previousAuthor} to my personal space’s trash after the new page is verified.
        </label>
      )}
      <div className="actions">
        {review && <button onClick={() => { agree(false); reviewed(undefined); }}>Back to changes</button>}
        {!isAsking && <button onClick={() => want(true)}>Replace it anyway</button>}
        <button className={isAsking ? undefined : "primary"} onClick={docs.close}>
          {isAsking ? "Cancel" : "Done"}
        </button>
        {plan.blocked && isAsking && (
          <button className="secondary" onClick={() => void job.load()}>
            Check again
          </button>
        )}
        {!plan.blocked && isAsking && review && (
          <ConfirmButton disabled={plan.changeAuthor && !agreed} className={plan.keepsOld ? "primary" : "danger"} confirm={() => void job.run(plan, review)}>
            {plan.isContinuing ? "Continue" : "Replace the page"}
          </ConfirmButton>
        )}
      </div>
    </>
  );
}

function DropView({ job, plan, hasChanged }: { job: Job; plan: CancelPlan; hasChanged: boolean }) {
  const { copyTitle, copyUrl, blocked } = plan;
  return (
    <>
      {hasChanged && <p role="alert">Something changed after you saw this, so nothing was done. This is how it is now.</p>}
      {blocked ? (
        <p role="alert">
          <Sentence text={blocked} />
        </p>
      ) : (
        <p>
          {copyUrl ? `The half-made page “${copyTitle}” goes to Confluence’s trash.` : "The half-made page is gone already. Galley only has to forget about it."} The doc keeps the page it has.
        </p>
      )}
      <PageLink url={copyUrl}>Open the half-made page</PageLink>
      <div className="actions">
        <button onClick={() => void job.load()}>Back</button>
        {blocked ? (
          <button className="secondary" onClick={() => void job.askDrop()}>
            Check again
          </button>
        ) : (
          <ConfirmButton className="danger" confirm={() => void job.drop(plan)}>
            Drop it
          </ConfirmButton>
        )}
      </div>
    </>
  );
}

function DroppedView({ job, result, close }: { job: Job; result: CancelResult; close: () => void }) {
  return (
    <>
      {result.failed ? (
        <p role="alert">
          <Sentence text={result.failed} />
        </p>
      ) : (
        <p role="status" className="outcome">
          <Check /> The half-made page is gone, and the doc has its page as before.
        </p>
      )}
      <div className="actions">
        <button className={result.failed ? undefined : "primary"} onClick={close}>
          Done
        </button>
        {result.failed && (
          <button className="primary" onClick={() => void job.askDrop()}>
            Check again
          </button>
        )}
      </div>
    </>
  );
}

function Outcome({ result, plan }: { result: ReplaceResult; plan: ReplacePlan }) {
  if (result.failed) {
    return (
      <p role="alert">
        It stopped halfway. <Sentence text={result.failed.replace(/ Run this again to go on.*$/, "")} />
      </p>
    );
  }
  if (result.isFinished) {
    return (
      <p role="status" className="outcome">
        <Check /> The page was replaced.
      </p>
    );
  }
  return (
    <>
      <p role="status" className="outcome">
        <Check /> The new page is complete, but it has a temporary title.
      </p>
      <p>{plan.keepsOld ? <Sentence text={plan.keepsOld} /> : "Another page still has the title. Rename or delete that one, then continue."}</p>
    </>
  );
}

function ResultView({ job, plan, result, titleOf, close }: Docs & { job: Job; plan: ReplacePlan; result: ReplaceResult }) {
  const hasNew = result.isFinished || result.url !== result.oldUrl;
  return (
    <>
      <Outcome result={result} plan={plan} />
      <p className="links">
        {hasNew && <PageLink url={result.url}>Open the new page</PageLink>}
        {!result.isFinished && <PageLink url={result.oldUrl}>Open the old page</PageLink>}
      </p>
      {result.names.length > 0 && <p role="alert">{listOf(result.names)} {result.names.length === 1 ? "is" : "are"} listed on the new page too.</p>}
      <div className="steps">
        {!result.isFinished && result.done.length > 0 && (
          <>
            <h3>Done so far</h3>
            <ul>
              {result.done.map((line) => (
                <li key={line}>{line.replace(/: https:\S+$/, ".")}</li>
              ))}
            </ul>
          </>
        )}
        {!result.failed && plan.linkedFrom.length > 0 && (
          <>
            <h3>Publish these docs again, so they link to the new page</h3>
            <DocLinks paths={plan.linkedFrom} titleOf={titleOf} close={close} />
          </>
        )}
      </div>
      <div className="actions">
        <button className={result.isFinished ? "primary" : undefined} onClick={close}>
          Done
        </button>
        {!result.isFinished && (
          <button className="primary" onClick={() => void job.load()}>
            Continue
          </button>
        )}
      </div>
    </>
  );
}

interface Props extends Docs {
  job: Job;
  connect: () => void;
}
export function ReplaceDialog({ job, connect, titleOf, close: hide }: Props) {
  const { phase } = job;
  const body = useRef<HTMLDivElement>(null);
  const opener = useRef(document.activeElement);
  useEffect(() => () => {
    const button = opener.current;
    if (document.activeElement === document.body && button instanceof HTMLElement && button.isConnected) {
      button.focus({ preventScroll: true });
    }
  }, []);
  function close() {
    hide();
    job.dismiss();
  }
  // The button that was pressed is gone, and the keyboard should not fall out of the dialog.
  useEffect(() => {
    if (!document.activeElement || document.activeElement === document.body) body.current?.focus();
  }, [phase.at]);
  const docs = { titleOf, close };
  return (
    <Dialog title={job.source ? "Replace original" : "Replace with a fresh page"} kind="replace" close={close}>
      <div ref={body} tabIndex={-1}>
        {phase.at === "loading" && (
          <>
            <p role="status">Looking at the page in Confluence…</p>
            <div className="actions">
              <button onClick={close}>Cancel</button>
            </div>
          </>
        )}
        {phase.at === "plan" && <PlanView key={phase.plan.approval} job={job} plan={phase.plan} hasChanged={phase.hasChanged} {...docs} />}
        {phase.at === "running" && (
          <>
            <p role="status">{phase.label}</p>
            <p>This can take a minute. You can close this window: the work goes on, and Galley tells you how it ended.</p>
          </>
        )}
        {phase.at === "drop" && <DropView key={phase.plan.approval} job={job} plan={phase.plan} hasChanged={phase.hasChanged} />}
        {phase.at === "dropped" && <DroppedView job={job} result={phase.result} close={close} />}
        {phase.at === "result" && <ResultView job={job} plan={phase.plan} result={phase.result} {...docs} />}
        {phase.at === "error" && (
          <>
            <p role="alert">
              {phase.text}
              {phase.code === "source-changed" && " Close this dialog and reopen the original to review it again."}
              {phase.isUnclear && " It is not clear how far it got. The old page only goes to the trash once the new one is complete. Check again to see what is there now."}
            </p>
            <div className="actions">
              <button onClick={close}>Cancel</button>
              {phase.code === "not-connected" || (job.source && phase.code === "wrong-site") ? (
                <button className="primary" onClick={connect}>
                  Connect
                </button>
              ) : phase.code !== "source-changed" && (
                <button className="primary" onClick={() => void job.load()}>
                  Check again
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}

function noticeFor({ phase, title, hasRun }: Job): { text: string; isAlert: boolean } | null {
  if (!hasRun) return null;
  if (phase.at === "running" && phase.isDropping) return { text: `Dropping the half-made page of “${title}”…`, isAlert: false };
  if (phase.at === "drop") return { text: `The half-made page of “${title}” was not dropped. Something changed first.`, isAlert: true };
  if (phase.at === "dropped") return { text: phase.result.failed ? `The half-made page of “${title}” may still be there.` : `The half-made page of “${title}” is gone.`, isAlert: !!phase.result.failed };
  if (phase.at === "running") return { text: `Making a fresh page for “${title}”…`, isAlert: false };
  if (phase.at === "error") return { text: `The page of “${title}” may not be replaced yet.`, isAlert: true };
  if (phase.at === "plan") return { text: `The page of “${title}” was not replaced. Something changed first.`, isAlert: true };
  if (phase.at !== "result") return null;
  if (phase.result.failed) return { text: `Replacing the page of “${title}” stopped halfway.`, isAlert: true };
  return { text: phase.result.isFinished ? `“${title}” has a fresh page.` : `“${title}” has a fresh page, with a temporary title.`, isAlert: false };
}

/** What goes on, or ended, while its dialog is closed. */
export function ReplaceNotices({ jobs, open, show }: { jobs: Job[]; open?: Job; show: (job: Job) => void }) {
  return jobs.map((job) => {
    const notice = job === open ? null : noticeFor(job);
    if (!notice) return null;
    return (
      <div key={job.path} className="replacing" role={notice.isAlert ? "alert" : "status"}>
        {notice.text} <button onClick={() => show(job)}>Show</button>
      </div>
    );
  });
}
