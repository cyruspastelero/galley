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
import { DestinationPicker, spaceKey } from "./Destination";
import { preparePictures } from "./images";
import { message } from "./model";
import type { Proof } from "./proof";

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

export function ConnectForm({ connect }: { connect: (request: Promise<Connection>) => void }) {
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
        <input name="site" placeholder="team.atlassian.net" required />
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

/** The account for one doc, or for the open folder. */
export function useAccount(path?: string) {
  const [account, setAccount] = useState<Connection>();
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  async function check(request: Promise<Connection>, label: string) {
    setProgress(label);
    setError("");
    try {
      setAccount(await request);
    } catch (reason) {
      // A token that is refused needs the form, just like no token at all.
      if (reason instanceof RequestError && reason.code === "not-connected") setAccount({ connected: false });
      setError(message(reason));
    } finally {
      setProgress("");
    }
  }
  const load = () => check(confluence.status(path), "Checking connection…");
  useEffect(() => {
    void load();
  }, [path]);
  return {
    account,
    progress,
    error,
    load,
    connect: (request: Promise<Connection>) => check(request, "Checking your token…"),
    disconnect: () => check(confluence.disconnect(account?.connected ? account.site : undefined), "Disconnecting…"),
  };
}

async function publishSaved(
  proof: Proof,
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
  const result = await confluence.publish(doc, pictures, destination, overwrite);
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

function usePublisher({ proof, root, page, activation }: PanelProps) {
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
      const published = await publishSaved(proof, setProgress, () => active.current, destination, overwrite);
      if (!published) return;
      if (destination) {
        try {
          localStorage.setItem(spaceKey(root), destination.spaceId);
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

function PublishActions(props: PanelProps & { site: string; disconnect: () => void }) {
  const { page } = props;
  const { progress, result, edited, error, needsSpace, publish, goBack } = usePublisher(props);
  const update = page.info?.page && !needsSpace;
  return (
    <>
      {result ? (
        <Success result={result} />
      ) : (
        <>
          <fieldset disabled={!!progress || !!page.error} hidden={!!edited}>
            {update ? (
              <button className="primary" onClick={() => publish()}>
                Update page
              </button>
            ) : (
              <DestinationPicker
                site={props.site}
                root={props.root}
                suggestion={page.info?.suggestedParent ?? null}
                create={publish}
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
      {progress && <p role="status">{progress}</p>}
      {error && <p role="alert">{error}</p>}
      <button className="disconnect" disabled={!!progress} onClick={props.disconnect}>
        Disconnect {props.site}
      </button>
    </>
  );
}

export function PublishPanel(props: PanelProps) {
  const { page, close } = props;
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    panel.current?.focus();
  }, [props.activation]);
  const { account, error, progress, connect, disconnect, load } = useAccount(page.info?.path);
  return (
    <aside ref={panel} tabIndex={-1} className="kit publish" aria-label="Publish to Confluence">
      <div className="row">
        <h2>Publish to Confluence</h2>
        <button aria-label="Close publish panel" onClick={close}>
          <X />
        </button>
      </div>
      <fieldset disabled={!!progress}>
        {account?.connected ? (
          <>
            <div className="identity">
              {account.personName}
              <small>{account.site}</small>
            </div>
            {page.error && (
              <p role="alert">
                {page.error} <button onClick={page.reload}>Retry</button>
              </p>
            )}
            {page.info && <PublishActions {...props} site={account.site} disconnect={disconnect} />}
            {!page.info && !page.error && <p role="status">Checking page…</p>}
            {!page.info && (
              <button className="disconnect" onClick={disconnect}>
                Disconnect {account.site}
              </button>
            )}
          </>
        ) : (
          account && <ConnectForm connect={connect} />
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
