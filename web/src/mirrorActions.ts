import type { Action } from "./Dialogs";
import type { Desk } from "./main";
import { viewNames, type View } from "./mirror";
import type { Send } from "./Toolbar";

const other = (view: View): View => (view === "confluence" ? "mine" : "confluence");

/** What the button in the toolbar does for the open doc. */
export function sendFor({ views, session, page, publish, push, show, original }: Desk): Send | undefined {
  const { mirror, place } = views;
  const update = { label: "Update page", run: publish };
  if (original && (!mirror || original.source.isReplacing)) return;
  if (!mirror) return page.info?.page ? update : { label: "Publish", run: publish };
  if (place === "mine") {
    const label = original?.folder ? "Add as new page" : "Add to Confluence";
    return { label, short: "Add", run: () => show("add"), isQuiet: true };
  }
  if (!mirror.isSynced) return { label: "Not synced" };
  const gone = mirror.conflicts.find(({ path, isGone }) => isGone && path === session.doc?.path);
  if (gone) return { label: "Page deleted…", run: () => views.askResolve(gone) };
  // A page that isn't in Confluence yet goes up with the plan, which knows its place in the tree.
  if (page.info?.page) return update;
  return views.running ? undefined : { label: "Review changes", run: push };
}

export function mirrorActions(desk: Desk): Action[] {
  const { views, session, push, reveal } = desk;
  const { mirror, place, view, running } = views;
  const go = {
    label: "Show " + viewNames[other(view)],
    run: () => {
      views.showView(other(view));
      reveal();
    },
  };
  const start = () => {
    views.showView("confluence");
    reveal();
    views.start();
  };
  const connect = { label: "Connect a Confluence site", run: views.connectAnother };
  const send = sendFor(desk);
  const sending: Action[] = [];
  if (session.doc && send?.run) sending.push({ label: mirror ? send.label : "Publish to Confluence", run: send.run });
  if (!mirror)
    return [
      ...(!running ? [{ label: "Push all changes to Confluence", run: push }] : []),
      ...sending,
      go,
      ...(!running ? [{ label: "Copy my personal space here", run: start }] : []),
      connect,
    ];
  const actions = [...sending, go];
  if (session.doc && place === "confluence" && !desk.dirty) actions.push({ label: "Copy to My docs", run: views.copy });
  if (mirror.isSynced && !running) {
    actions.push({ label: "Sync now", run: views.sync });
    if (view === "confluence") actions.push({ label: "Bulk sync", run: views.bulk });
    if (view === "confluence" && send?.run !== push) actions.push({ label: "Review changes for Confluence", run: push });
  }
  if (views.canToggle) actions.push({ label: mirror.isSynced ? "Turn syncing off" : "Turn syncing on", run: views.toggle });
  return [...actions, connect];
}

/** True when the key did something. */
export function mirrorKeys({ views, push, reveal }: Desk, key: string) {
  const { mirror, view } = views;
  if (key === "v") {
    views.showView(other(view));
    reveal();
  } else if (views.running || !mirror?.isSynced) return false;
  else if (key === "s") views.sync();
  else if (key === "r" && view === "confluence") push();
  else return false;
  return true;
}
