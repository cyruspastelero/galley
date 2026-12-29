import { useLayoutEffect, useRef, useState } from "react";
import type { Doc } from "../../src/core/types";
import { RequestError } from "./api";
import { confluence, pageUrl, type Connection, type OriginalPreview } from "./confluence";
import { Dialog } from "./Dialogs";
import { message } from "./model";
import { SourceLocation } from "./Original";
import type { Proof } from "./proof";
import { ConnectForm, type usePage } from "./Publish";

interface Props {
  doc: Doc;
  proof: Proof;
  page: ReturnType<typeof usePage>;
  close: () => void;
}

/** Older copies may have a page link but no verified source. Keep that link fixed. */
function useLink({ doc, proof, page, close }: Props) {
  const [initial] = useState(() => ({ doc, linked: page.info?.page?.url }));
  const [address, setAddress] = useState(initial.linked ?? "");
  const [preview, show] = useState<OriginalPreview>();
  const [connectSite, ask] = useState<string>();
  const [error, fail] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef(true);
  const sending = useRef(false);
  const url = initial.linked ?? address.trim();
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  function current() {
    const { doc, draft, saving, loadError } = proof.snapshot();
    return !draft && !saving && !loadError && doc?.path === initial.doc.path && doc.hash === initial.doc.hash &&
      page.ready && !page.info?.source && page.info?.page?.url === initial.linked;
  }

  async function check() {
    if (sending.current || !current()) return;
    if (!pageUrl(url) || new URL(url).port) return fail("Enter the full HTTPS address of a Confluence page.");
    sending.current = true;
    setBusy(true);
    fail("");
    try {
      const result = await confluence.linkOriginal(initial.doc, url, preview?.approval);
      if (!active.current) return;
      if (preview) {
        page.reload();
        close();
      } else if (current()) show(result);
    } catch (reason) {
      if (!active.current) return;
      show(undefined);
      fail(message(reason));
      if (reason instanceof RequestError && (reason.code === "not-connected" || reason.code === "wrong-site")) ask(new URL(url).host);
      if (preview || (reason instanceof RequestError && reason.code === "source-changed")) page.reload();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return {
    address, setAddress, initial, busy, setBusy, fail, error, ask, connectSite,
    preview, show, check, stale: !current(), empty: !url,
  };
}

function LinkAccount({ link, site }: { link: ReturnType<typeof useLink>; site: string }) {
  const { busy, setBusy, ask, error, fail } = link;
  async function connect(request: Promise<Connection>) {
    setBusy(true);
    try {
      const account = await request;
      if (!account.connected || account.site !== site) return fail("Connect to " + site + " to check this page.");
      ask(undefined);
      fail("");
    } catch (reason) {
      fail(message(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="publish connect">
      <p role="alert">{error}</p>
      <fieldset disabled={busy}><ConnectForm site={site} fixedSite connect={connect} /></fieldset>
    </div>
  );
}

export function LinkOriginal(props: Props) {
  const link = useLink(props);
  const { address, initial, busy, error, connectSite, preview, check, stale, empty } = link;
  const { close } = props;
  const destination = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { (preview ? destination.current : input.current)?.focus(); }, [preview, connectSite]);
  const cancel = <button type="button" disabled={busy} onClick={close}>Cancel</button>;
  const back = !initial.linked && (
    <button type="button" disabled={busy} onClick={() => { link.show(undefined); link.ask(undefined); link.fail(""); }}>Back</button>
  );
  return (
    <Dialog title="Link original" kind="link-page" close={close} locked={busy}>
      <p>Link <strong>{initial.doc.title}</strong> to the Confluence page you copied. Both versions stay as they are.</p>
      {stale ? (
        <p role="alert">The document or its page link changed. Close this dialog and check the page again.</p>
      ) : preview ? (
        <>
          <div className="link-preview" tabIndex={-1} ref={destination}>
            <SourceLocation source={preview} label={"Confluence v" + preview.version} />
          </div>
          <p>You can review changes before updating or replacing this page.</p>
          <div className="actions">
            {cancel}
            {back}
            <button className="primary" type="button" disabled={busy}
              onKeyDown={(event) => { if (event.repeat) event.preventDefault(); }}
              onClick={(event) => { if (event.detail <= 1) void check(); }}>
              {busy ? "Linking…" : "Link original"}
            </button>
          </div>
        </>
      ) : connectSite ? (
        <>
          <LinkAccount link={link} site={connectSite} />
          <div className="actions">{cancel}{back}</div>
        </>
      ) : (
        <form onSubmit={(event) => { event.preventDefault(); void check(); }}>
          <label>
            Confluence page URL
            <input ref={input} type="url" name="page" required placeholder="https://team.atlassian.net/wiki/spaces/…"
              value={address} readOnly={!!initial.linked} disabled={busy}
              onChange={(event) => { link.setAddress(event.target.value); link.fail(""); }} />
          </label>
          {initial.linked && <small>This doc already has a link. You can only link it to that page.</small>}
          {error && <p role="alert">{error}</p>}
          <div className="actions">
            {cancel}
            <button className="primary" disabled={busy || empty}>{busy ? "Checking…" : "Check page"}</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
