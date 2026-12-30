import { useEffect, useMemo, useState } from "react";
import type { DocSummary } from "../../src/core/types";
import { ChooseParent, parents } from "./ChooseParent";
import { Picker, type Option } from "./Destination";
import { Dialog } from "./Dialogs";
import { childFolder, trashFor, type Mirror } from "./mirror";
import { message } from "./model";
import { ConnectForm, useAccount, WantedSite } from "./Publish";
import type { Views } from "./useViews";

/** Takes the place of the folder field, because in Confluence pages go under pages. */
export function ParentField({ mirror, docs, path }: { mirror: Mirror; docs: DocSummary[]; path: string }) {
  const options = parents(mirror, docs);
  const [parent, setParent] = useState<Option>(options.find((option) => option.id === path.replace(/\/$/, "")) ?? options[0]!);
  return (
    <>
      <Picker name="parent" label="Under" options={options} selected={parent} select={setParent} />
      <input type="hidden" name="folder" value={parent.id ? childFolder(parent.id) : mirror.folder} />
    </>
  );
}

function AddDialog({ views, doc, hasSource, close }: { views: Views; doc: DocSummary; hasSource: boolean; close: () => void }) {
  const mirror = views.mirror!;
  const options = useMemo(() => parents(mirror, views.docs), [mirror, views.docs]);
  const [choice, choose] = useState<typeof options[number]>();
  const parent = options.find((item) => item.id === choice?.id && item.remoteId === choice.remoteId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const isIndex = /(^|\/)index\.md$/i.test(doc.path);
  const under = isIndex ? 0 : views.docs.filter((item) => item.path.startsWith(childFolder(doc.path) + "/")).length;
  async function submit() {
    if (!parent || busy) return;
    setBusy(true);
    setError("");
    try {
      await views.add(parent.id || null, parent.remoteId);
    } catch (reason) {
      setError(message(reason));
      setBusy(false);
    }
  }
  return (
    <Dialog title="Add to Confluence" kind="add-to-space" locked={busy} close={close}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="location-content">
          <p>
            Move <strong>{doc.title}</strong> from My docs to <strong>{mirror.spaceName}</strong>
            {under > 0 && `, including ${under === 1 ? "the doc" : under + " docs"} under it`}.
          </p>
          {hasSource && <p>Moving this copy removes its link to the original. To keep the same page, cancel and choose <strong>Update original</strong>.</p>}
          <ChooseParent options={options} selected={parent} select={choose} busy={busy} />
          <output>
            {parent ? (
              <><span>{[mirror.spaceName, ...parent.above, parent.label].join(" / ")} / </span><strong>{doc.title}</strong></>
            ) : choice ? "That location changed. Choose another folder or page." : "Select a location to see the full path."}
          </output>
          <small>
            {mirror.isSynced ? "Review only what you move before sending it to Confluence." : "Syncing is off. This move stays on your computer for now."}
          </small>
          {error && <p role="alert">{error}</p>}
        </div>
        <div className="actions">
          <button type="button" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={busy || !parent}>
            {busy ? "Moving…" : mirror.isSynced ? "Add and review" : "Add"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function ResolveDialog({ views, close }: { views: Views; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const conflict = views.target!;
  async function submit() {
    setBusy(true);
    setError("");
    try {
      await views.resolve(conflict);
      close();
    } catch (reason) {
      setError(message(reason));
      setBusy(false);
    }
  }
  return (
    <Dialog title="Use Confluence’s version?" close={() => !busy && close()}>
      <p>
        <strong>{conflict.title}</strong> becomes what it is in Confluence now. If its page is gone there, the doc goes
        away here too. Your version goes to <code translate="no">{trashFor(conflict.path, views.mirror)}</code>, and you
        can restore it from that folder.
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        <button disabled={busy} onClick={close}>
          Cancel
        </button>
        <button className="danger" disabled={busy} onClick={submit}>
          Use Confluence’s version
        </button>
      </div>
    </Dialog>
  );
}

function GoneDialog({ views, close }: { views: Views; close: () => void }) {
  const [busy, setBusy] = useState<"" | "back" | "delete">("");
  const [error, setError] = useState("");
  const conflict = views.target!;
  async function submit(kind: "back" | "delete") {
    setBusy(kind);
    setError("");
    try {
      if (kind === "back") return await views.putBack(conflict); // Its review takes the place of this dialog.
      await views.resolve(conflict);
      close();
    } catch (reason) {
      setError(message(reason));
      setBusy("");
    }
  }
  return (
    <Dialog title="Page deleted in Confluence" locked={!!busy} close={close}>
      <p>
        <strong>{conflict.title}</strong>: {conflict.reason} Your copy is still here. Do you want to delete it too?
      </p>
      <p>
        You can put it back as a new page. It gets a new address, and the old comments and history don’t come along. You
        review it before anything is sent.
      </p>
      <p>
        If you delete it here too, your copy goes to <code translate="no">{trashFor(conflict.path, views.mirror)}</code>.
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        <button disabled={!!busy} onClick={close}>
          Decide later
        </button>
        <button className="danger" disabled={!!busy} onClick={() => submit("delete")}>
          {busy === "delete" ? "Deleting…" : "Delete here too"}
        </button>
        <button className="primary" disabled={!!busy} onClick={() => submit("back")}>
          {busy === "back" ? "Checking…" : "Put it back"}
        </button>
      </div>
    </Dialog>
  );
}

function ConnectDialog({ views, close }: { views: Views; close: () => void }) {
  const { account, progress, error, connect, load } = useAccount(undefined, views.wantedSite());
  const [hasAdded, setAdded] = useState(false);
  const isAnother = views.isAddingSite();
  const isConnected = isAnother ? hasAdded : !!account?.connected;
  const others = account?.sites ?? [];
  useEffect(() => {
    if (isConnected) views.connected();
  }, [isConnected]);
  return (
    <Dialog title="Connect to Confluence" close={() => !progress && close()}>
      <div className="publish connect">
        <fieldset disabled={!!progress}>
          {account && !account.connected && account.wanted ? (
            <WantedSite site={account.wanted} />
          ) : (
            isAnother && others.length > 0 && <p>{others.join(" and ")} {others.length === 1 ? "stays" : "stay"} connected.</p>
          )}
          {!isConnected && (account || (isAnother && error)) && (
            <ConnectForm
              site={views.wantedSite() ?? (account && !account.connected ? account.wanted : undefined)}
              connect={(request) => {
                connect(request);
                request.then(() => setAdded(true), () => undefined);
              }}
            />
          )}
        </fieldset>
      </div>
      {progress && <p role="status">{progress}</p>}
      {error && (
        <p role="alert">
          {error} {!account && <button onClick={load}>Retry</button>}
        </p>
      )}
    </Dialog>
  );
}

interface Props {
  modal: string | undefined;
  views: Views;
  path: string;
  hasSource?: boolean;
  close: () => void;
}
export function MirrorModals({ modal, views, path, hasSource = false, close }: Props) {
  const doc = views.docs.find((item) => item.path === path);
  if (modal === "connect") return <ConnectDialog views={views} close={close} />;
  if (modal === "resolve" && views.target?.isGone) return <GoneDialog views={views} close={close} />;
  if (modal === "resolve" && views.target) return <ResolveDialog views={views} close={close} />;
  if (modal === "add" && views.mirror && doc) return <AddDialog views={views} doc={doc} hasSource={hasSource} close={close} />;
  return null;
}
