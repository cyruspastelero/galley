import { useEffect, useState } from "react";
import type { DocSummary } from "../../src/core/types";
import { Picker, type Option } from "./Destination";
import { Dialog } from "./Dialogs";
import { childFolder, docsIn, inOrder, trashFor, type Mirror } from "./mirror";
import { message } from "./model";
import { ConnectForm, useAccount, WantedSite } from "./Publish";
import type { Views } from "./useViews";

const top: Option = { id: "", label: "Top of the space" };

/** Pages, then Confluence's folders, each with the names of what it is under. */
function parents(mirror: Mirror, docs: DocSummary[]): Option[] {
  const pages = inOrder(docsIn("confluence", docs, mirror), mirror.order);
  const names = new Map(Object.entries(mirror.folders));
  for (const page of pages) names.set(childFolder(page.path), page.title);
  const above = (path: string) => {
    const parts = childFolder(path).split("/");
    const found = parts.slice(0, -1).map((_, index) => names.get(parts.slice(0, index + 1).join("/")));
    return found.filter(Boolean).join(" / ");
  };
  const folder = (path: string) => ["Folder", above(path)].filter(Boolean).join(" · ");
  return [
    top,
    ...pages.map(({ path, title }) => ({ id: path, label: title, detail: above(path) })),
    ...Object.entries(mirror.folders).map(([path, title]) => ({ id: path, label: title, detail: folder(path) })),
  ];
}

/** Takes the place of the folder field, because in Confluence pages go under pages. */
export function ParentField({ mirror, docs, path }: { mirror: Mirror; docs: DocSummary[]; path: string }) {
  const options = parents(mirror, docs);
  const [parent, setParent] = useState(options.find((option) => option.id === path) ?? top);
  return (
    <>
      <Picker name="parent" label="Under" options={options} selected={parent} select={setParent} />
      <input type="hidden" name="folder" value={parent.id ? childFolder(parent.id) : mirror.folder} />
    </>
  );
}

function AddDialog({ views, doc, close }: { views: Views; doc: DocSummary; close: () => void }) {
  const mirror = views.mirror!;
  const [parent, setParent] = useState(top);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const isIndex = /(^|\/)index\.md$/i.test(doc.path);
  const under = isIndex ? 0 : views.docs.filter((item) => item.path.startsWith(childFolder(doc.path) + "/")).length;
  async function submit() {
    setBusy(true);
    setError("");
    try {
      await views.add(parent.id || null);
    } catch (reason) {
      setError(message(reason));
      setBusy(false);
    }
  }
  return (
    <Dialog title="Add to Confluence" close={() => !busy && close()}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <p>
          <strong>{doc.title}</strong> moves from My docs to the Confluence view
          {under > 0 && `, with the ${under === 1 ? "doc" : under + " docs"} under it`}.{" "}
          {mirror.isSynced
            ? "You see the changes first. Nothing is sent until you approve them."
            : "Syncing is off, so nothing is sent for now."}
        </p>
        <Picker
          name="parent"
          label="Under"
          options={parents(mirror, views.docs)}
          selected={parent}
          select={setParent}
        />
        {error && <p role="alert">{error}</p>}
        <div className="actions">
          <button type="button" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {mirror.isSynced ? "Add and review" : "Add"}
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

function ConnectDialog({ views, close }: { views: Views; close: () => void }) {
  const { account, progress, error, connect, load } = useAccount();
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
              site={account && !account.connected ? account.wanted : undefined}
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
  close: () => void;
}
export function MirrorModals({ modal, views, path, close }: Props) {
  const doc = views.docs.find((item) => item.path === path);
  if (modal === "connect") return <ConnectDialog views={views} close={close} />;
  if (modal === "resolve" && views.target) return <ResolveDialog views={views} close={close} />;
  if (modal === "add" && views.mirror && doc) return <AddDialog views={views} doc={doc} close={close} />;
  return null;
}
