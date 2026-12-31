import { useEffect, useMemo } from "react";
import { ChevronRight, FileText, Folder, FolderOpen, Link2, PencilLine, TriangleAlert } from "lucide-react";
import type { DocSummary } from "../../src/core/types";
import { type Arrange, useArranging } from "./arrange";
import type { Folds } from "./folds";
import { link } from "./model";
import { unread } from "./proof";
import type { TreeItem } from "./tree";

export type Mark = "changed" | "conflict";
interface TreeProps {
  root: string;
  path: string;
  /** Reopen the selected branch even on a second visit to the same route. */
  visit?: { path: string };
  select: (path: string) => void;
  reference: (item: TreeItem) => void;
  folds: Folds;
  /** Lets the reader put items in another order or folder. */
  arrange?: Arrange;
  /** In My docs the folder itself is a destination beside its parent page. */
  openFolders?: boolean;
  marks?: Map<string, Mark>;
  /** While a space is being copied, nothing in it is news. */
  isQuiet?: boolean;
}
interface LevelProps extends TreeProps {
  reveal: (item: HTMLElement | null) => void;
  row: ReturnType<typeof useArranging>["row"];
}

function MarkIcon({ mark }: { mark: Mark }) {
  const label = mark === "conflict" ? "Changed here and in Confluence" : "Changed here";
  return (
    <b className="mark" data-mark={mark} role="img" aria-label={label} title={label}>
      {mark === "conflict" ? <TriangleAlert /> : <PencilLine />}
    </b>
  );
}

function PageLink({ doc, props }: { doc: DocSummary; props: LevelProps }) {
  const current = props.path === doc.path;
  const mark = props.marks?.get(doc.path);
  return (
    <a
      ref={current ? props.reveal : undefined}
      href={link(doc.path)}
      draggable={props.arrange ? false : undefined}
      title={doc.path}
      onClick={() => props.select(doc.path)}
      aria-current={current ? "page" : undefined}
    >
      <FileText />
      <span>{doc.title}</span>
      {mark && <MarkIcon mark={mark} />}
      {!current && !mark && !props.isQuiet && unread(props.root, doc.path, doc.modifiedAt) && <i aria-label="Unread" role="img" />}
    </a>
  );
}

export function CopyButton({ item, reference }: { item: TreeItem; reference: TreeProps["reference"] }) {
  return (
    <button className="copy-reference" title="Copy link or path" aria-label={"Copy link or path for " + item.title} onClick={() => reference(item)}>
      <Link2 />
    </button>
  );
}

function FolderLink({ item, props, open }: { item: TreeItem; props: LevelProps; open?: boolean }) {
  const { folder, title, page } = item;
  const label = "Open folder " + title;
  return (
    <a
      className={page ? "open-folder" : undefined}
      href={link(folder)}
      draggable={props.arrange ? false : undefined}
      onClick={() => props.select(folder)}
      title={label}
      aria-label={page ? label : undefined}
      aria-current={props.path === folder ? "page" : undefined}
    >
      {page || open ? <FolderOpen /> : <Folder />}
      {!page && <span translate="no">{title}</span>}
    </a>
  );
}

function Branch({ item, props }: { item: TreeItem; props: LevelProps }) {
  const { page, folder, title, children } = item;
  const open = props.folds.isOpen(folder);
  const selected = props.path === folder;
  useEffect(() => {
    if (props.path.startsWith(folder) && props.path !== page?.path) props.folds.set(folder, true);
    // Not when the folds change: a click on "Collapse all folders" also closes the branch of the open document.
  }, [props.path, props.visit, folder, page?.path]);
  const toggle = () => props.folds.set(folder, !open);
  return (
    <li>
      <div className="tree-row" data-selected={selected || undefined} ref={selected ? props.reveal : undefined} {...props.row(item)}>
        {page || props.openFolders ? (
          <>
            <button className="tree-disclosure" onClick={toggle} aria-expanded={open} aria-label={(open ? "Collapse " : "Expand ") + title}>
              <ChevronRight />
            </button>
            {page && <PageLink props={props} doc={page} />}
            {props.openFolders && <FolderLink item={item} props={props} open={open} />}
          </>
        ) : (
          <button className="tree-folder" aria-expanded={open} onClick={toggle} title={title}>
            <ChevronRight />
            {open ? <FolderOpen /> : <Folder />}
            <span translate="no">{title}</span>
          </button>
        )}
        <CopyButton item={item} reference={props.reference} />
      </div>
      {open && <Level items={children} {...props} />}
    </li>
  );
}

function Level({ items, ...props }: LevelProps & { items: TreeItem[] }) {
  return (
    <ul className="doc-tree">
      {items.map((item) => {
        if (item.children.length) return <Branch key={item.folder} item={item} props={props} />;
        const selected = !!item.folder && props.path === item.folder;
        return (
          <li key={item.path}>
            <div className="tree-row" data-selected={selected || undefined} ref={selected ? props.reveal : undefined} {...props.row(item)}>
              {item.page ? <PageLink props={props} doc={item.page} /> : (
                <p className="empty-folder">
                  <Folder />
                  <span>{item.title}</span>
                  <small>Empty</small>
                </p>
              )}
              {props.openFolders && item.folder && item.page && <FolderLink item={item} props={props} />}
              <CopyButton item={item} reference={props.reference} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function DocTree(props: TreeProps & { items: TreeItem[] }) {
  // A collapsed ancestor may open later. Reveal the row when it appears, once per route.
  const visit = props.visit?.path === props.path ? props.visit : undefined;
  const reveal = useMemo(() => {
    let pending = !!props.path;
    return (item: HTMLElement | null) => {
      if (!item || !pending) return;
      pending = false;
      item.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
  }, [props.path, visit]);
  const { row, list } = useArranging(props.items, props.folds, props.arrange);
  return <div ref={list}><Level {...props} visit={visit} reveal={reveal} row={row} /></div>;
}
