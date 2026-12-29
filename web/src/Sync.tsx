import { useEffect, useState } from "react";
import { Check, ExternalLink } from "lucide-react";
import { api, RequestError } from "./api";
import { confluence, type ImportedPage, type PushPlan, type PushResult, type PushStep } from "./confluence";
import { Dialog } from "./Dialogs";
import { preparePictures } from "./images";
import { message } from "./model";

const labels: Record<PushStep["action"], string> = {
  create: "New pages",
  move: "Move",
  update: "Update",
  delete: "Move to Confluence’s trash",
  blocked: "Needs you first",
};
const order = Object.keys(labels) as PushStep["action"][];

const countOf = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

function Steps({ steps }: { steps: PushStep[] }) {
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
                <li key={step.path}>
                  {step.url ? (
                    <a href={step.url} target="_blank" rel="noreferrer">
                      {step.title} <ExternalLink />
                    </a>
                  ) : (
                    <span>{step.title}</span>
                  )}
                  {step.detail && <small>{action === "blocked" ? step.detail : "Under " + step.detail}</small>}
                  {step.notes.map((note) => (
                    <small key={note}>{note}</small>
                  ))}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

/** Shows the exact changes, and applies those and nothing else. */
export function PushDialog({ close, connect }: { close: () => void; connect: () => void }) {
  const [plan, setPlan] = useState<PushPlan>();
  const [result, setResult] = useState<PushResult>();
  const [progress, setProgress] = useState("Comparing with Confluence…");
  const [error, setError] = useState<{ text: string; code?: string }>();
  const [spaces, setSpaces] = useState<{ id: string; name: string }[]>();
  const [spaceId, setSpaceId] = useState("");

  async function attempt(work: () => Promise<void>, label: string) {
    setProgress(label);
    setError(undefined);
    try {
      await work();
    } catch (reason) {
      const code = reason instanceof RequestError ? reason.code : undefined;
      setError({ text: message(reason), code });
      if (code === "needs-space") setSpaces((await confluence.spaces()).spaces);
    } finally {
      setProgress("");
    }
  }
  const load = (space = spaceId) =>
    attempt(async () => {
      setPlan(undefined);
      setPlan(await confluence.pushPlan(space));
    }, "Comparing with Confluence…");
  useEffect(() => {
    void load();
  }, []);

  function push({ approval, steps }: PushPlan) {
    return attempt(async () => {
      const pictures: Record<string, Record<number, string>> = {};
      for (const { action, path } of steps) {
        if (action !== "create" && action !== "update") continue;
        pictures[path] = (await preparePictures((await api.doc(path)).assets, path)).pictures;
      }
      setProgress("Updating Confluence…");
      setResult(await confluence.push(approval, pictures, spaceId));
    }, "Preparing pictures…");
  }

  const ready = plan?.steps.filter((step) => step.action !== "blocked") ?? [];
  const deletes = ready.filter((step) => step.action === "delete").length;
  return (
    <Dialog title="Push to Confluence" close={() => progress !== "Updating Confluence…" && close()}>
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
          {result.failed && (
            <p role="alert">
              Stopped at “{result.failed.title}”: {result.failed.reason} Nothing after it was changed.
            </p>
          )}
        </>
      ) : (
        plan && (plan.steps.length ? <Steps steps={plan.steps} /> : <p>Confluence already matches this folder.</p>)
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
      {progress && <p role="status">{progress}</p>}
      {error && <p role="alert">{error.text}</p>}
      <div className="actions">
        {error?.code === "not-connected" && <button onClick={connect}>Connect</button>}
        {(error || result?.failed) && !spaces && (
          <button
            onClick={() => {
              setResult(undefined);
              void load();
            }}
          >
            Check again
          </button>
        )}
        <button disabled={!!progress} onClick={close}>
          {result ? "Done" : "Cancel"}
        </button>
        {plan && !result && ready.length > 0 && (
          <button className={deletes ? "danger" : "primary"} disabled={!!progress} onClick={() => push(plan)}>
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

interface ImportProps {
  close: () => void;
  connect: () => void;
  /** The personal space is already here, so only other pages can come in. */
  hasMirror: boolean;
}
export function ImportDialog({ close, connect, hasMirror }: ImportProps) {
  const [source, setSource] = useState<"mine" | "link">(hasMirror ? "link" : "mine");
  const [pages, setPages] = useState<ImportedPage[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; code?: string }>();
  async function submit(form: FormData) {
    setBusy(true);
    setError(undefined);
    try {
      setPages((await confluence.import(source === "mine" ? null : String(form.get("page")))).pages);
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
                <span>{page.title}</span>
                <small>
                  {results[page.result]}
                  {page.reason && ": " + page.reason}
                  {page.lost.length > 0 && ". Kept in Confluence, not editable here: " + page.lost.join(", ")}
                </small>
              </li>
            ))}
          </ul>
          <div className="actions">
            <button className="primary" onClick={close}>
              Done
            </button>
          </div>
        </div>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit(new FormData(event.currentTarget));
          }}
        >
          <p>
            {hasMirror
              ? "Copies pages from another space into My docs. Nothing changes in Confluence, and your copy stays on this computer."
              : "Copies pages into this folder. Nothing changes in Confluence."}
          </p>
          {!hasMirror && (
            <label>
              Pages
              <select value={source} onChange={(event) => setSource(event.target.value === "mine" ? "mine" : "link")}>
                <option value="mine">My personal space</option>
                <option value="link">Another space or page</option>
              </select>
            </label>
          )}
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
            {error?.code === "not-connected" && (
              <button type="button" onClick={connect}>
                Connect
              </button>
            )}
            <button type="button" disabled={busy} onClick={close}>
              Cancel
            </button>
            <button className="primary" disabled={busy}>
              Import
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
