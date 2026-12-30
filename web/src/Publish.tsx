import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, ExternalLink, X } from "lucide-react";
import { markerFor } from "../../src/core/dialect";
import type { Doc } from "../../src/core/types";
import { RequestError } from "./api";
import {
  confluence,
  pageUrl,
  type Connection,
  type Destination,
  type OriginalPage,
  type PageInfo,
  type PageTarget,
  type Publication,
} from "./confluence";
import { DestinationPicker, OnSite, spaceKey } from "./Destination";
import { Dialog } from "./Dialogs";
import { preparePictures } from "./images";
import { message } from "./model";
import { SourceLocation } from "./Original";
import type { Proof } from "./proof";
import { requireCurrent, type Review } from "./review";
import { ReviewChanges } from "./ReviewChanges";
import { SiteField } from "./Sites";

export function usePage(doc?: Doc) {
  const [info, setInfo] = useState<PageInfo & { path: string; hash: string; attempt: number }>();
  const [failure, setFailure] = useState<{ path: string; attempt: number; text: string }>();
  const [attempt, setAttempt] = useState(0);
  const path = doc?.path;
  useEffect(() => {
    if (!path || !doc) return;
    let active = true;
    setFailure(undefined);
    confluence.page(path).then(
      (data) => {
        if (active) setInfo({ ...data, path, hash: doc.hash, attempt });
      },
      (reason) => {
        if (active) setFailure({ path, attempt, text: message(reason) });
      },
    );
    return () => {
      active = false;
    };
  }, [path, doc?.hash, attempt]);
  const error = failure && failure.path === path && failure.attempt === attempt ? failure.text : "";
  return {
    path,
    info: info?.path === path ? info : undefined,
    ready: !!info && info.path === path && info.hash === doc?.hash && !error,
    refreshing: info?.attempt !== attempt,
    error,
    reload: () => setAttempt((count) => count + 1),
  };
}

interface PanelProps {
  activation: number;
  target?: PageTarget;
  root: string;
  proof: Proof;
  page: ReturnType<typeof usePage>;
  /** Fixed when the review opens, even if the page or the doc changes meanwhile. */
  source?: OriginalPage;
  close: () => void;
}

export function ConnectForm({ connect, site: wanted, fixedSite }: {
  connect: (request: Promise<Connection>) => void;
  site?: string;
  fixedSite?: boolean;
}) {
  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const token = form.elements.namedItem("token") as HTMLInputElement;
    const site = form.elements.namedItem("site") as HTMLInputElement;
    const email = form.elements.namedItem("email") as HTMLInputElement;
    const request = confluence.connect(fixedSite && wanted ? wanted : site.value.trim(), email.value.trim(), token.value);
    token.value = "";
    connect(request);
  }
  return (
    <form onSubmit={submit} autoComplete="off">
      <label>
        Confluence address
        <input name="site" placeholder="team.atlassian.net" defaultValue={wanted} readOnly={fixedSite} required />
      </label>
      <label>
        Email
        <input name="email" type="email" required />
      </label>
      <label>
        API token
        <input name="token" type="password" autoComplete="off" required />
      </label>
      <a href="https://id.atlassian.com/manage-profile/security/api-tokens" target="_blank" rel="noreferrer">
        Get an API token <ExternalLink />
      </a>
      <p>Galley keeps your token in macOS Keychain and creates pages with your own account.</p>
      <button className="primary" type="submit">
        Connect
      </button>
    </form>
  );
}

function Success({ result }: { result: Publication }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(result.url);
      setCopied(true);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }
  return (
    <section>
      <h3 role="status">
        <Check />
        {result.created ? "Page created" : "Page updated"}
      </h3>
      <p>{result.title}</p>
      <p>
        {result.created ? "Created" : "Updated"} as {result.personName}.
        {!result.isAuthor && " Confluence may show a different author."}
      </p>
      <div className="row">
        <a href={result.url} target="_blank" rel="noreferrer">
          Open page <ExternalLink />
        </a>
        <button className="secondary" onClick={copyLink}>
          {copied ? <Check /> : <Copy />}Copy link
        </button>
      </div>
      {failed && <p role="alert">Copy the link from “Open page” using your browser’s menu.</p>}
      {result.notes.map((note, index) => (
        <p key={index} data-level={note.level}>
          {note.message}
        </p>
      ))}
    </section>
  );
}

/** The account for one doc, or for the open folder. `site` is the one the reader chose, if any. */
export function useAccount(path?: string, site?: string) {
  const [account, setAccount] = useState<Connection>();
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const latest = useRef(0);
  async function check(request: Promise<Connection>, label: string) {
    // An answer that comes late must not show the account of another site.
    const turn = (latest.current += 1);
    const isLatest = () => turn === latest.current;
    setProgress(label);
    setError("");
    try {
      const answer = await request;
      if (isLatest()) setAccount(answer);
    } catch (reason) {
      if (!isLatest()) return;
      // A token that is refused needs the form, just like no token at all.
      if (reason instanceof RequestError && reason.code === "not-connected") setAccount({ connected: false, sites: [] });
      setError(message(reason));
    } finally {
      if (isLatest()) setProgress("");
    }
  }
  const status = () => confluence.status(path, site);
  const load = () => check(status(), "Checking connection…");
  useEffect(() => {
    void load();
  }, [path, site]);
  return {
    account,
    progress,
    error,
    load,
    /** Another site may be the one this doc needs, so what was connected does not decide which one is used. */
    connect: (request: Promise<Connection>) => check(request.then(status), "Checking your token…"),
    disconnect: () => check(confluence.disconnect(account?.connected ? account.site : undefined).then(status), "Disconnecting…"),
  };
}

async function publishSaved(
  proof: Proof,
  site: string,
  progress: (value: string) => void,
  active: () => boolean,
  source?: OriginalPage,
  destination?: Destination,
  overwrite?: string,
  review?: Review,
) {
  if (!destination && !review) throw new RequestError("Review the changes first.", "plan-changed");
  if (review) requireCurrent(proof, review);
  progress("Saving edits…");
  const doc = await proof.savedDocument();
  if (!active()) return;
  progress("Preparing pictures…");
  const { pictures, skipped } = await preparePictures(doc.assets, doc.path);
  if (!active()) return;
  if (review) requireCurrent(proof, review);
  const latest = proof.snapshot();
  if (latest.draft || latest.doc?.hash !== doc.hash || latest.loadError) {
    throw new Error("The document changed. Review it and try publishing again.");
  }
  progress(destination ? "Creating page…" : "Updating page…");
  const comparison = review?.comparison.approval;
  const result = source
    ? await confluence.updateOriginal(doc, pictures, source.key, comparison!, overwrite)
    : await confluence.publish(doc, pictures, destination ?? { site }, overwrite, comparison);
  for (const asset of skipped) {
    const marker = markerFor(asset);
    if (!result.notes.some((note) => note.message.includes(marker))) {
      result.notes.push({
        level: "warning",
        line: 1,
        message: marker + " could not be drawn. Add it to the page manually.",
      });
    }
  }
  return result;
}

/** Publishing would replace something in Confluence, so the reader has to agree first. */
const NEEDS_CONSENT = new Set(["edited-in-confluence", "would-lose-content", "page-exists"]);

function usePublisher({ proof, root, page, site, source }: PanelProps & { site: string }) {
  const [progress, setProgress] = useState("");
  const [result, setResult] = useState<Publication>();
  const [edited, setEdited] = useState<{ url: string; reason: string; losesContent: boolean; approval?: string; destination?: Destination; review?: Review }>();
  const [reviewing, setReviewing] = useState<"open" | "stale" | undefined>(source || page.info?.page ? "open" : undefined);
  const [error, setError] = useState("");
  const [needsSpace, setNeedsSpace] = useState(false);
  const [stale, setStale] = useState(false);
  const changed = !!source && (stale || page.info?.source?.key !== source.key || !!page.info.source.isReplacing);
  const active = useRef(true);
  const sending = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  function fail(reason: unknown, destination?: Destination, review?: Review) {
    if (review && reason instanceof RequestError && reason.code === "plan-changed") {
      setReviewing("stale");
      return;
    }
    setReviewing(undefined);
    if (reason instanceof RequestError) {
      if (source && reason.code === "source-changed") {
        setStale(true);
        return;
      }
      if (reason.code && NEEDS_CONSENT.has(reason.code) && (pageUrl(reason.url) || !reason.url)) {
        setEdited({ url: reason.url ?? "", reason: reason.message, losesContent: reason.code === "would-lose-content", approval: reason.approval, destination, review });
        return;
      }
      if (!source && !review && reason.code === "needs-space") setNeedsSpace(true);
    }
    setError(message(reason));
  }

  async function publish(destination?: Destination, overwrite?: string, review?: Review) {
    if (sending.current || changed || (source && (!review || destination || source.site !== site))) return;
    sending.current = true;
    setError("");
    setEdited(undefined);
    try {
      const published = await publishSaved(proof, site, setProgress, () => active.current, source, destination, overwrite, review);
      if (!published) return;
      if (destination) {
        try {
          localStorage.setItem(spaceKey(root, site), destination.spaceId);
        } catch {
          setError("Page published. Allow browser storage to remember this space.");
        }
      }
      setNeedsSpace(false);
      setResult(published);
      setReviewing(undefined);
      page.reload();
    } catch (reason) {
      fail(reason, destination, review);
      if (source) page.reload();
    } finally {
      sending.current = false;
      setProgress("");
    }
  }
  return {
    progress, result, edited, error, needsSpace, changed, publish, reviewing,
    openReview: () => { setError(""); setReviewing("open"); },
    remake: () => { setReviewing(undefined); setNeedsSpace(true); },
    closeReview: () => { setReviewing(undefined); page.reload(); },
    goBack: () => setEdited(undefined),
  };
}

interface ActionsProps extends PanelProps {
  site: string;
  person: string;
  /** Other sites are connected too, so the reader has to see which one this is. */
  several: boolean;
  disconnect: () => void;
  connectAnother: () => void;
}
function PublishActions(props: ActionsProps) {
  const { page, site, several, source } = props;
  const parent = page.info?.suggestedParent;
  const { progress, result, edited, error, needsSpace, changed, publish, goBack, reviewing, openReview, closeReview, remake } = usePublisher(props);
  const update = page.info?.page && !needsSpace;
  const reviewButton = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  function cancelReview() {
    restore.current = true;
    closeReview();
  }
  useEffect(() => {
    if (!reviewing && restore.current) {
      restore.current = false;
      reviewButton.current?.focus();
    }
  }, [reviewing]);
  return (
    <>
      {result ? (
        <Success result={result} />
      ) : changed || (!source && page.info?.source) ? (
        <p role="alert">The document or its source changed. Close this panel and reopen Update original to review it again.</p>
      ) : (
        <>
          <fieldset disabled={!!progress || !!page.error || (!!source && !page.ready)} hidden={!!edited} data-busy={!!progress || undefined}>
            {source ? (
              <>
                <SourceLocation source={source} />
                <p>Update this page’s text and pictures. Its address and history stay the same.</p>
                {source.isCurrent && <small>No local changes since version {source.version}.</small>}
                <button ref={reviewButton} className="primary" onClick={openReview}>Review changes</button>
              </>
            ) : update ? (
              <>
                <p>Sends this doc’s text and pictures.</p>
                {several && <OnSite site={site} />}
                <button ref={reviewButton} className="primary" onClick={openReview}>Review changes</button>
              </>
            ) : (
              <DestinationPicker
                site={props.site}
                root={props.root}
                suggestion={parent?.site === site ? parent : null}
                create={publish}
                isSiteShown={several}
              />
            )}
          </fieldset>
          {reviewing && !page.error && createPortal(
            <Dialog title="Review changes" kind="update-review" close={cancelReview} locked={!!progress}>
              <ReviewChanges
                proof={props.proof}
                mode="update"
                source={source}
                target={props.target}
                person={props.person}
                stale={reviewing === "stale"}
                reload={openReview}
                close={cancelReview}
                remake={source ? undefined : remake}
                progress={progress}
                accept={(review) => void publish(undefined, undefined, review)}
              />
            </Dialog>,
            document.body,
          )}
          {edited && (
            <section>
              {edited.losesContent && <h3>Some parts would be lost</h3>}
              <p role="alert">{edited.reason}</p>
              {edited.url && (
                <a href={edited.url} target="_blank" rel="noreferrer">
                  Open the page <ExternalLink />
                </a>
              )}
              {several && <OnSite site={site} />}
              <button className="primary" autoFocus onClick={goBack}>
                Go back
              </button>
              <button className="quiet-danger" disabled={!!source && !page.ready} onClick={() => publish(edited.destination, edited.approval, edited.review)}>
                {edited.losesContent ? "Publish without these parts" : "Update with this version"}
              </button>
            </section>
          )}
        </>
      )}
      {progress && (
        <p role="status" className="busy">
          {progress}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="accounts">
        <button disabled={!!progress} onClick={props.connectAnother}>
          Connect another site
        </button>
        <button disabled={!!progress} onClick={props.disconnect}>
          Disconnect
        </button>
      </div>
    </>
  );
}

export function WantedSite({ site }: { site: string }) {
  return (
    <p>
      This belongs to <span translate="no">{site}</span>, which is not connected. Your other sites stay connected.
    </p>
  );
}

export function PublishPanel(props: PanelProps) {
  const { page, close, source } = props;
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    panel.current?.focus();
  }, [props.activation]);
  const [picked, pick] = useState<string>();
  const [isAdding, setAdding] = useState(false);
  const { account, error, progress, connect, disconnect, load } = useAccount(page.path, source?.site ?? picked);
  const several = !!account && account.sites.length > 1;
  const canPick = !source && !page.info?.source && several && !!page.info && !page.info.page;
  const heading = source ? "Update original" : "Publish to Confluence";
  return (
    <aside ref={panel} tabIndex={-1} className="kit publish" aria-label={heading}>
      <div className="row">
        <h2>{heading}</h2>
        <button aria-label="Close publish panel" onClick={close}>
          <X />
        </button>
      </div>
      <fieldset disabled={!!progress}>
        {isAdding ? (
          <>
            <p>Your other sites stay connected.</p>
            <ConnectForm
              connect={(request) => {
                connect(request);
                request.then(() => setAdding(false), () => undefined);
              }}
            />
            <button className="quiet" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </>
        ) : account?.connected && source && account.site !== source.site ? (
          <p role="alert">This page belongs to {source.site}. Reopen Update original to check the connection.</p>
        ) : account?.connected ? (
          <>
            <div className="identity">
              {account.personName}
              <small translate="no">{account.site}</small>
            </div>
            {canPick && <SiteField sites={account.sites} site={account.site} pick={pick} />}
            {page.error && (
              <p role="alert">
                {page.error} <button onClick={page.reload}>Retry</button>
              </p>
            )}
            {page.info && (
              <PublishActions
                {...props}
                key={account.site + ":" + props.activation}
                site={account.site}
                person={account.personName}
                several={several}
                disconnect={() => void disconnect().then(() => pick(undefined))}
                connectAnother={() => setAdding(true)}
              />
            )}
            {!page.info && !page.error && <p role="status">Checking page…</p>}
            {!page.info && (
              <div className="accounts">
                <button onClick={disconnect}>Disconnect</button>
              </div>
            )}
          </>
        ) : account?.needsSite && !source ? (
          <>
            <p>You are connected to more than one site, and nothing in this doc says which one it is for.</p>
            <SiteField sites={account.sites} pick={pick} />
          </>
        ) : (
          account && (
            <>
              {account.wanted && <WantedSite site={account.wanted} />}
              <ConnectForm connect={connect} site={source?.site ?? account.wanted} />
            </>
          )
        )}
      </fieldset>
      {progress && <p role="status">{progress}</p>}
      {error && (
        <p role="alert">
          {error}{" "}
          {!account && (
            <>
              <button onClick={load}>Retry</button>
              <button onClick={disconnect}>Disconnect</button>
            </>
          )}
        </p>
      )}
    </aside>
  );
}
