import { useEffect, useState } from "react";
import { ChevronRight, FileText, Folder, FolderOpen, PencilLine, TriangleAlert } from "lucide-react";
import type { DocSummary } from "../../src/core/types";
import { link } from "./model";
import { unread } from "./proof";
import type { TreeItem } from "./tree";

export type Mark = "changed" | "conflict";
interface TreeProps {
  root: string;
  path: string;
  select: (path: string) => void;
  marks?: Map<string, Mark>;
  /** While a space is being copied, nothing in it is news. */
  isQuiet?: boolean;
}

function MarkIcon({ mark }: { mark: Mark }) {
  const label = mark === "conflict" ? "Changed here and in Confluence" : "Changed here";
  return (
    <b className="mark" data-mark={mark} role="img" aria-label={label} title={label}>
      {mark === "conflict" ? <TriangleAlert /> : <PencilLine />}
    </b>
  );
}

function PageLink({ doc, props }: { doc: DocSummary; props: TreeProps }) {
  const current = props.path === doc.path;
  const mark = props.marks?.get(doc.path);
  return (
    <a
      href={link(doc.path)}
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

function Branch({ item, props }: { item: TreeItem; props: TreeProps }) {
  const [open, setOpen] = useState(true);
  const { page, folder, title, children } = item;
  useEffect(() => {
    if (props.path.startsWith(folder) && props.path !== page?.path) setOpen(true);
  }, [props.path, folder, page?.path]);
  const toggle = () => setOpen(!open);
  return (
    <div>
      {page ? (
        <div className="folder-page">
          <button onClick={toggle} aria-expanded={open} aria-label={(open ? "Collapse " : "Expand ") + title}>
            <ChevronRight />
          </button>
          <PageLink props={props} doc={page} />
        </div>
      ) : (
        <button aria-expanded={open} onClick={toggle}>
          <ChevronRight />
          {open ? <FolderOpen /> : <Folder />}
          <span translate="no">{title}</span>
        </button>
      )}
      {open && (
        <div className="branch">
          <DocTree items={children} {...props} />
        </div>
      )}
    </div>
  );
}

export function DocTree({ items, ...props }: TreeProps & { items: TreeItem[] }) {
  return (
    <>
      {items.map((item) => {
        if (item.children.length) return <Branch key={item.folder} item={item} props={props} />;
        if (item.page) return <PageLink key={item.path} props={props} doc={item.page} />;
        return (
          <p className="empty-folder" key={item.folder}>
            <Folder />
            <span>{item.title}</span>
            <small>Empty</small>
          </p>
        );
      })}
    </>
  );
}
