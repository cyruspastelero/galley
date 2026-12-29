import { useMemo } from "react";
import type { DocSummary } from "../../src/core/types";
import type { Mirror } from "./mirror";

function foldersIn(mirror: Mirror, docs: DocSummary[]) {
  const prefix = mirror.folder + "/";
  const folders = new Set(Object.keys(mirror.folders).filter((path) => path.startsWith(prefix)));
  for (const { path } of [...docs, ...mirror.changes]) {
    if (!path.startsWith(prefix)) continue;
    let end = path.lastIndexOf("/");
    while (end >= prefix.length) {
      folders.add(path.slice(0, end));
      end = path.lastIndexOf("/", end - 1);
    }
  }
  const titles = new Map(docs.map(({ path, title }) => [path, title]));
  const choices = [...folders].map((path) => {
    let parent = mirror.folder;
    const label = path.slice(prefix.length).split("/").map((part) => {
      parent += "/" + part;
      return mirror.folders[parent] ?? titles.get(parent + ".md") ?? titles.get(parent + "/index.md") ?? part;
    }).join(" / ");
    return { path, label };
  });
  return choices.sort((a, b) => a.label.localeCompare(b.label));
}

interface Props {
  mirror: Mirror;
  docs: DocSummary[];
  folder: string;
  pick: (folder: string) => void;
  busy: boolean;
}

export function BulkScope({ mirror, docs, folder, pick, busy }: Props) {
  const folders = useMemo(() => foldersIn(mirror, docs), [mirror, docs]);
  return (
    <>
      <label>
        Sync in {mirror.spaceName}
        <select value={folder} disabled={busy} onChange={(event) => pick(event.target.value)}>
          <option value="">Entire personal space</option>
          {folder && !folders.some(({ path }) => folder === path) && <option value={folder} disabled>{folder}</option>}
          {folders.map(({ path, label }) => <option key={path} value={path}>{label}</option>)}
        </select>
      </label>
      <p>
        {folder ? "This includes the folder’s page and all pages inside it. " : ""}
        Galley brings in changed pages first. You review changes before anything goes to Confluence.
        My docs and other spaces stay untouched.
      </p>
    </>
  );
}
