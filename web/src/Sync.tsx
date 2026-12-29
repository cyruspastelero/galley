import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, ExternalLink } from "lucide-react";
import type { SyncProgress } from "../../src/core/progress";
import { api, RequestError } from "./api";
import { BulkScope, foldersIn } from "./BulkScope";
import { confluence, type ImportedPage, type LeftOut, type PushPlan, type PushResult, type PushStep } from "./confluence";
import { Dialog } from "./Dialogs";
import { preparePictures } from "./images";
import type { MirrorConflict } from "./mirror";
import { link, message } from "./model";
import { saveEverything } from "./proof";
import { SiteField, useSites } from "./Sites";
import { Progress } from "./SyncProgress";
import type { useWorkspace } from "./workspace";

const labels: Record<PushStep["action"], string> = {
  create: "New pages",
  move: "Move",
  update: "Update",
  delete: "Move to Confluence’s trash",
  blocked: "Needs attention",
};
const order = Object.keys(labels) as PushStep["action"][];

const countOf = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

function Steps({ steps, paths, actions }: { steps: PushStep[]; paths: boolean; actions: (step: PushStep) => ReactNode }) {
  return (
    <div className="steps">
      {order.map((action) => {
        const items = steps.filter((step) => step.action === action);
        if (!items.length) return null;
        return (
          <section key={action} data-action={action}>
            <h3>{labels[action]}</h3>
            <ul>
              {items.map((step) => (
                <li key={step.path + ":" + step.detail}>
                  {step.url && action !== "blocked" ? (
                    <a href={step.url} target="_blank" rel="noreferrer">
                      {step.title} <ExternalLink />
                    </a>
                  ) : (
                    <span>{step.title}</span>
                  )}
                  {(paths || action === "blocked") && <small translate="no">{step.path}</small>}
                  {step.detail && <small>{action === "blocked" ? step.detail : "Under " + step.detail}</small>}
                  {step.notes.map((note) => (
                    <small key={note}>{note}</small>
                  ))}
                  {action === "blocked" && actions(step)}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

/** The docs of a mixed folder that this push does nothing to. */
function LeftOutDocs({ docs }: { docs: LeftOut[] }) {
  const sites = [...new Set(docs.map(({ site }) => site))];
  return sites.map((site) => {
    const items = docs.filter((doc) => doc.site === site);
    return (
      <details key={site} className="left-out">
        <summary>
          {countOf(items.length, "doc")} left out. {items.length === 1 ? "It belongs" : "They belong"} to {site}
        </summary>
        <ul>
          {items.map(({ path, title }) => (
            <li key={path}>
              <span>{title}</span>
              <small translate="no">{path}</small>
            </li>
          ))}
        </ul>
      </details>
    );
  });
}

interface PushProps {
  workspace: ReturnType<typeof useWorkspace>;
  mode: "push" | "bulk" | "added";
  initialFolder: string;
  close: () => void;
  open: (path: string, target?: { site: string; pageId: string }) => void;
  resolve: (conflict: MirrorConflict) => void;
  /** `isAnother` when the site that is missing is not the only one. */
  connect: (isAnother: boolean, folder?: string) => void;
}
/** Shows the exact changes, and applies those and nothing else. */
export function PushDialog({ workspace, mode, initialFolder, close, connect, open, resolve }: PushProps) {
  const bulk = mode === "bulk";
  const scoped = mode !== "push";
  const sites = useSites();
  const { mirror, docs, state } = workspace;
  const [folder, setFolder] = useState<string | undefined>(scoped ? initialFolder : "");
  const folders = useMemo(() => bulk && mirror ? foldersIn(mirror, docs) : [], [bulk, mirror, docs]);
  const hasScope = !bulk || (mirror?.isSynced && (folder === "" || folders.some(({ id }) => id === folder)));
  const [plan, setPlan] = useState<PushPlan>();
  const [result, setResult] = useState<PushResult>();
  const [progress, setProgress] = useState(bulk ? "" : "Comparing with Confluence…");
  const anotherSync = bulk && !progress && (!!mirror?.isRunning || !!workspace.progress);
  const canReview = hasScope && !anotherSync && !progress;
  const [preparing, setPreparing] = useState<SyncProgress>();
  const [sending, setSending] = useState(false);
  const dismissed = useRef(false);
  const [error, setError] = useState<{ text: string; code?: string }>();
  const [spaces, setSpaces] = useState<{ id: string; name: string }[]>();
  const [spaceId, setSpaceId] = useState("");

  const { site } = sites;
  const dismiss = () => {
    dismissed.current = true;
    close();
  };
  const scope = folder || mirror?.folder;
  const save = () => saveEverything(state?.root ?? "", (path) =>
    !scope || path.startsWith(scope + "/") || (!!folder && path === folder + ".md"));
  async function attempt(work: () => Promise<void>, label: string) {
    setProgress(label);
    setError(undefined);
    try {
      await work();
    } catch (reason) {
      const code = reason instanceof RequestError ? reason.code : undefined;
      setError({ text: message(reason), code });
      if (code === "needs-space") setSpaces((await confluence.spaces(site)).spaces);
      if (code === "needs-site") sites.reload();
    } finally {
      setProgress("");
      setPreparing(undefined);
      setSending(false);
    }
  }
  const load = (space = spaceId) =>
    attempt(async () => {
      if (!hasScope) throw new Error("Choose a folder or your entire personal space.");
      setPlan(undefined);
      if (mode === "added" && !folder) throw new Error("The document moved. Open it again to review its changes.");
      await save();
      if (dismissed.current) return;
      setPlan(scoped ? await confluence.bulkPlan(folder || null) : await confluence.pushPlan(space, site));
    }, "Comparing with Confluence…");
  // Another site means another plan, and its spaces have nothing to do with those of the first.
  useEffect(() => {
    if (bulk || !sites.isLoaded) return;
    setPlan(undefined);
    setSpaces(undefined);
    setSpaceId("");
    if (sites.isOpen) setProgress("");
    else void load("");
  }, [sites.isLoaded, sites.isOpen, site]);
  useEffect(() => {
    if (bulk || !sites.error) return;
    setProgress("");
    setError({ text: sites.error });
  }, [sites.error]);

  function push(plan: PushPlan) {
    return attempt(async () => {
      if (!hasScope) throw new Error("The selection changed. Check for changes again.");
      await save();
      if (dismissed.current) return;
      const pictures: Record<string, Record<number, string>> = {};
      const pages = plan.steps.filter(({ action }) => action === "create" || action === "update");
      for (const [completed, { path }] of pages.entries()) {
        setPreparing({ phase: "pictures", completed, total: pages.length, path });
        const { assets } = await api.doc(path);
        if (dismissed.current) return;
        pictures[path] = (await preparePictures(assets, path)).pictures;
        if (dismissed.current) return;
      }
      setSending(true);
      setPreparing(undefined);
      setProgress("Updating Confluence…");
      setResult(scoped ? await confluence.bulkSync(folder || null, plan.approval, pictures) : await confluence.push(plan, pictures, spaceId));
    }, "Preparing pictures…");
  }

  const ready = plan?.steps.filter((step) => step.action !== "blocked") ?? [];
  const blocked = plan?.steps.filter((step) => step.action === "blocked") ?? [];
  const local = useMemo(() => new Set(docs.map(({ path }) => path)), [docs]);
  const conflicts = useMemo(() => new Map(mirror?.conflicts.map((item) => [item.path, item])), [mirror]);
  const actions = ({ title, path, url, reviewPageId }: PushStep) => {
    const conflict = conflicts.get(path);
    const target = reviewPageId && plan && !conflict?.isMoved ? { site: plan.site, pageId: reviewPageId } : undefined;
    return (
      <div className="step-actions">
        {target && local.has(path) && (
          <button className="secondary" disabled={!canReview} aria-label={"Review changes for " + title}
            onClick={() => open(path, target)}>Review changes</button>
        )}
        {local.has(path) && (
          <button disabled={!!progress} aria-label={"Open document " + title} onClick={() => open(path)}>Open document</button>
        )}
        {conflict && mirror?.isSynced && (
          <button disabled={!canReview || mirror.isRunning} aria-label={"Use Confluence’s version of " + title}
            onClick={() => resolve(conflict)}>Use Confluence’s version…</button>
        )}
        {url && <a href={url} target="_blank" rel="noreferrer" aria-label={"Open " + title + " in Confluence"}>Open in Confluence <ExternalLink /></a>}
      </div>
    );
  };
  const deletes = ready.filter((step) => step.action === "delete").length;
  const current = preparing ?? workspace.progress;
  const pick = (path: string | undefined) => {
    setFolder(path);
    setPlan(undefined);
    setError(undefined);
  };
  const content = (
    <>
      {bulk && mirror && (
        <BulkScope name={mirror.spaceName} folders={folders} folder={folder} pick={pick}
          reviewing={!!plan || !!error} busy={!!progress} finished={!!result} />
      )}
      {bulk && !progress && !result && !hasScope && plan && <p role="alert">Your selection changed. Choose a folder and check again.</p>}
      {anotherSync && !result && <p role="status">Another sync is running. You can continue when it finishes.</p>}
      {!bulk && sites.several && !sites.isFixed && !result && <SiteField sites={sites.sites} site={site} pick={sites.pick} disabled={!!progress} />}
      {result ? (
        <>
          <p role="status">
            <Check /> {countOf(result.done.length, "change")} made in Confluence.
          </p>
          {result.done.some((step) => step.notes.length > 0) && (
            <div className="steps">
              <h3>Missing from pages</h3>
              <ul>
                {result.done
                  .filter((step) => step.notes.length > 0)
                  .map((step) => (
                    <li key={step.action + step.path}>
                      <span>{step.title}</span>
                      {step.notes.map((note) => (
                        <small key={note}>{note}</small>
                      ))}
                    </li>
                  ))}
              </ul>
            </div>
          )}
          {blocked.length > 0 && <Steps steps={blocked} paths={scoped} actions={actions} />}
          {result.failed && (
            <p role="alert">
              Stopped at “{result.failed.title}”: {result.failed.reason} Nothing after it was changed.
            </p>
          )}
        </>
      ) : (
        plan && (!bulk || !progress) && (
          <>
            {!!blocked.length && !progress && <p role="status">{ready.length
              ? "Only the ready changes will be sent. Review the other items separately."
              : "Nothing is ready to send. Resolve the items below, then check again."}</p>}
            {plan.steps.length ? <Steps steps={plan.steps} paths={scoped} actions={actions} /> : <p role="status">{scoped ? "Up to date. Nothing to send." : "Confluence already matches this folder."}</p>}
            <LeftOutDocs docs={plan.leftOut} />
          </>
        )
      )}
      {spaces && !plan && (
        <label>
          Space for new pages
          <select
            value={spaceId}
            onChange={(event) => {
              setSpaceId(event.target.value);
              void load(event.target.value);
            }}
          >
            <option value="">Choose a space</option>
            {spaces.map((space) => (
              <option key={space.id} value={space.id}>
                {space.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {progress && (current ? <Progress value={current} /> : <p role="status">{progress}</p>)}
      {error && <p role="alert">{error.text}</p>}
    </>
  );
  return (
    <Dialog
      kind="bulk-dialog"
      title={bulk ? "Bulk sync" : mode === "added" ? "Review added documents" : "Push to Confluence"}
      locked={sending || (scoped && !plan && !!progress)}
      close={dismiss}
    >
      <div className="location-content">{content}</div>
      {sites.several && plan && !result && ready.length > 0 && (
        <p className="on-site">
          These changes go to <span translate="no">{plan.site}</span> only.
        </p>
      )}
      <div className="actions">
        {isMissingSite(error?.code) && <button onClick={() => connect(error?.code === "wrong-site", folder)}>Connect</button>}
        {((error && !spaces) || result?.failed || blocked.length > 0) && (
          <button
            disabled={!canReview}
            onClick={() => {
              setResult(undefined);
              if (!bulk && sites.error) sites.reload();
              else void load();
            }}
          >
            Check again
          </button>
        )}
        <button disabled={sending || (!!progress && !plan)} onClick={dismiss}>
          {result || (plan && !ready.length && !progress) ? "Done" : "Cancel"}
        </button>
        {bulk && !plan && !error && !result && (
          <button className="primary" disabled={!canReview} onClick={() => load()}>Check for changes</button>
        )}
        {plan && !result && !error && ready.length > 0 && (
          <button className={deletes ? "danger" : "primary"} disabled={!canReview} onClick={() => push(plan)}>
            {deletes ? `Make ${countOf(ready.length, "change")}, delete ${deletes}` : `Make ${countOf(ready.length, "change")}`}
          </button>
        )}
      </div>
    </Dialog>
  );
}

const results: Record<ImportedPage["result"], string> = {
  created: "Copied here",
  updated: "Updated here",
  unchanged: "Already up to date",
  skipped: "Skipped",
};

const isMissingSite = (code?: string) => code === "not-connected" || code === "wrong-site";

interface ImportProps {
  close: () => void;
  select: (path: string) => void;
  connect: (isAnother: boolean) => void;
  /** The personal space is already here, so only other pages can come in. */
  hasMirror: boolean;
}
export function ImportDialog({ close, connect, hasMirror, select }: ImportProps) {
  const [source, setSource] = useState<"mine" | "link">(hasMirror ? "link" : "mine");
  const sites = useSites();
  const [pages, setPages] = useState<ImportedPage[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; code?: string }>();
  const first = pages?.[0];
  function openCopy(path: string) {
    select(path);
    location.hash = link(path);
    close();
  }
  async function submit(form: FormData) {
    setBusy(true);
    setError(undefined);
    try {
      setPages((await (source === "mine" ? confluence.import(null, sites.site) : confluence.import(String(form.get("page"))))).pages);
    } catch (reason) {
      setError({ text: message(reason), code: reason instanceof RequestError ? reason.code : undefined });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title="Import from Confluence" close={() => !busy && close()}>
      {pages ? (
        <div className="steps">
          <ul>
            {pages.map((page) => (
              <li key={page.path}>
                {page.result === "skipped" ? <span>{page.title}</span> : (
                  <a
                    href={link(page.path)}
                    aria-label={"Open " + page.title + " in My docs"}
                    title={page.path}
                    onClick={() => {
                      select(page.path);
                      close();
                    }}
                  >
                    {page.title}
                  </a>
                )}
                <small>
                  {results[page.result]}
                  {page.reason && ": " + page.reason}
                  {page.lost.length > 0 && ". Kept in Confluence, not editable here: " + page.lost.join(", ")}
                </small>
              </li>
            ))}
          </ul>
          <div className="actions">
            <button onClick={close}>Done</button>
            {first && first.result !== "skipped" && (
              <button className="primary" onClick={() => openCopy(first.path)}>Open in My docs</button>
            )}
          </div>
        </div>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit(new FormData(event.currentTarget));
          }}
        >
          <p>Import copies pages into My docs. You can review each copy there before updating the original in Confluence.</p>
          {!hasMirror && (
            <label>
              Pages
              <select value={source} onChange={(event) => setSource(event.target.value === "mine" ? "mine" : "link")}>
                <option value="mine">My personal space</option>
                <option value="link">Another space or page</option>
              </select>
            </label>
          )}
          {source === "mine" && sites.several && <SiteField sites={sites.sites} site={sites.site} pick={sites.pick} disabled={busy} />}
          {source === "link" && (
            <label>
              Address
              <input name="page" type="url" required placeholder="https://team.atlassian.net/wiki/spaces/…" />
              <small>A page brings the pages under it too.</small>
            </label>
          )}
          {busy && <p role="status">Copying pages…</p>}
          {error && <p role="alert">{error.text}</p>}
          <div className="actions">
            {isMissingSite(error?.code) && (
              <button type="button" onClick={() => connect(error?.code === "wrong-site")}>
                Connect
              </button>
            )}
            <button type="button" disabled={busy} onClick={close}>
              Cancel
            </button>
            <button className="primary" disabled={busy || (source === "mine" && sites.isOpen)}>
              Import
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
