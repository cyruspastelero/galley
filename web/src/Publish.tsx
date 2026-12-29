import { useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, X } from "lucide-react";
import { markerFor } from "../../src/core/dialect";
import type { Doc } from "../../src/core/types";
import { RequestError } from "./api";
import {
  confluence,
  pageUrl,
  type Connection,
  type Destination,
  type PageInfo,
  type Publication,
} from "./confluence";
import { DestinationPicker, OnSite, spaceKey } from "./Destination";
import { preparePictures } from "./images";
import { message } from "./model";
import type { Proof } from "./proof";
import { SiteField } from "./Sites";

export function usePage(doc?: Doc) {
  const [info, setInfo] = useState<PageInfo & { path: string }>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const path = doc?.path;
  useEffect(() => {
    if (!path) return;
    let active = true;
    setError("");
    confluence.page(path).then(
      (data) => {
        if (active) setInfo({ ...data, path });
      },
      (reason) => {
        if (active) setError(message(reason));
      },
    );
    return () => {
      active = false;
    };
  }, [path, doc?.hash, attempt]);
  return {
    path,
    info: info?.path === path ? info : undefined,
    error,
    reload: () => setAttempt((count) => count + 1),
  };
}

interface PanelProps {
  activation: number;
  root: string;
  proof: Proof;
  page: ReturnType<typeof usePage>;
  close: () => void;
}

export function ConnectForm({ connect, site: wanted }: { connect: (request: Promise<Connection>) => void; site?: string }) {
  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const token = form.elements.namedItem("token") as HTMLInputElement;
    const site = form.elements.namedItem("site") as HTMLInputElement;
    const email = form.elements.namedItem("email") as HTMLInputElement;
    const request = confluence.connect(site.value.trim(), email.value.trim(), token.value);
    token.value = "";
    connect(request);
  }
  return (
    <form onSubmit={submit} autoComplete="off">
      <label>
        Confluence address
        <input name="site" placeholder="team.atlassian.net" defaultValue={wanted} required />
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
    disconnect: () => check(confluence.disconnect(account?.connected ? account.site : undefined).then(() => confluence.status(path)), "Disconnecting…"),
  };
}

async function publishSaved(
  proof: Proof,
  site: string,
  progress: (value: string) => void,
  active: () => boolean,
  destination?: Destination,
  overwrite?: string,
) {
  progress("Saving edits…");
  const doc = await proof.savedDocument();
  if (!active()) return;
  progress("Preparing pictures…");
  const { pictures, skipped } = await preparePictures(doc.assets, doc.path);
  if (!active()) return;
  const latest = proof.snapshot();
  if (latest.draft || latest.doc?.hash !== doc.hash || latest.loadError) {
    throw new Error("The document changed. Review it and try publishing again.");
  }
  progress(destination ? "Creating page…" : "Updating page…");
  const result = await confluence.publish(doc, pictures, destination ?? { site }, overwrite);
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

function usePublisher({ proof, root, page, activation, site }: PanelProps & { site: string }) {
  const [progress, setProgress] = useState("");
  const [result, setResult] = useState<Publication>();
  const [edited, setEdited] = useState<{ url: string; reason: string; losesContent: boolean; approval?: string; destination?: Destination }>();
  const [error, setError] = useState("");
  const [needsSpace, setNeedsSpace] = useState(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    setResult(undefined);
  }, [activation]);

  function fail(reason: unknown, destination?: Destination) {
    if (reason instanceof RequestError) {
      if (reason.code && NEEDS_CONSENT.has(reason.code) && (pageUrl(reason.url) || !reason.url)) {
        setEdited({ url: reason.url ?? "", reason: reason.message, losesContent: reason.code === "would-lose-content", approval: reason.approval, destination });
        return;
      }
      if (reason.code === "needs-space") setNeedsSpace(true);
    }
    setError(message(reason));
  }

  async function publish(destination?: Destination, overwrite?: string) {
    setError("");
    setEdited(undefined);
    try {
      const published = await publishSaved(proof, site, setProgress, () => active.current, destination, overwrite);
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
      page.reload();
    } catch (reason) {
      fail(reason, destination);
    } finally {
      setProgress("");
    }
  }
  return { progress, result, edited, error, needsSpace, publish, goBack: () => setEdited(undefined) };
}

interface ActionsProps extends PanelProps {
  site: string;
  /** Other sites are connected too, so the reader has to see which one this is. */
  several: boolean;
  disconnect: () => void;
  connectAnother: () => void;
}
function PublishActions(props: ActionsProps) {
  const { page, site, several } = props;
  const parent = page.info?.suggestedParent;
  const { progress, result, edited, error, needsSpace, publish, goBack } = usePublisher(props);
  const update = page.info?.page && !needsSpace;
  return (
    <>
      {result ? (
        <Success result={result} />
      ) : (
        <>
          <fieldset disabled={!!progress || !!page.error} hidden={!!edited} data-busy={!!progress || undefined}>
            {update ? (
              <>
                <p>Sends this doc’s text and pictures.</p>
                {several && <OnSite site={site} />}
                <button className="primary" onClick={() => publish()}>
                  Update page
                </button>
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
              <button className="quiet-danger" onClick={() => publish(edited.destination, edited.approval)}>
                {edited.losesContent ? "Publish without these parts" : "Replace it with this version"}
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
  const { page, close } = props;
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    panel.current?.focus();
  }, [props.activation]);
  const [picked, pick] = useState<string>();
  const [isAdding, setAdding] = useState(false);
  const { account, error, progress, connect, disconnect, load } = useAccount(page.path, picked);
  const several = !!account && account.sites.length > 1;
  const canPick = several && !!page.info && !page.info.page;
  return (
    <aside ref={panel} tabIndex={-1} className="kit publish" aria-label="Publish to Confluence">
      <div className="row">
        <h2>Publish to Confluence</h2>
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
                key={account.site}
                site={account.site}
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
        ) : account?.needsSite ? (
          <>
            <p>You are connected to more than one site, and nothing in this doc says which one it is for.</p>
            <SiteField sites={account.sites} pick={pick} />
          </>
        ) : (
          account && (
            <>
              {account.wanted && <WantedSite site={account.wanted} />}
              <ConnectForm connect={connect} site={account.wanted} />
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
