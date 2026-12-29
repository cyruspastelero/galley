import { useEffect, useState } from "react";
import { Check, Copy, X } from "lucide-react";
import type { Asset, CopyResult, CopyTarget } from "../../src/core/types";
import { markerFor } from "../../src/core/dialect";
import { api } from "./api";
import { diagram, png } from "./images";

function item(result: Promise<CopyResult>, target: CopyTarget) {
  const plain = result.then((data) => new Blob([data.text], { type: "text/plain" }));
  return new ClipboardItem({
    "text/plain": plain,
    ...(target === "markdown"
      ? {}
      : {
          "text/html": result.then((data) => new Blob([data.html], { type: "text/html" })),
        }),
  });
}

type Kit = { path: string; data: CopyResult; target: CopyTarget };
export function useCopy(path: string, notify: (message: string) => void) {
  const [kit, setKit] = useState<Kit>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setKit(undefined);
  }, [path]);
  async function copy(target: CopyTarget, existing?: CopyResult) {
    if (busy) return;
    if (!navigator.clipboard?.write || !window.ClipboardItem) {
      notify("Open Galley on localhost in a browser with clipboard access.");
      return;
    }
    setBusy(true);
    try {
      const result = existing ? Promise.resolve(existing) : api.copy(path, target);
      const [data] = await Promise.all([result, navigator.clipboard.write([item(result, target)])]);
      setKit(data.assets.length || data.notes.length ? { data, target, path } : undefined);
      notify("Text copied");
    } catch {
      notify("Could not copy. Check the server and clipboard permission, then try again.");
    } finally {
      setBusy(false);
    }
  }
  return {
    copy,
    close: () => setKit(undefined),
    busy,
    kit: kit?.path === path && (
      <PasteKit
        path={path}
        data={kit.data}
        close={() => setKit(undefined)}
        repeat={() => copy(kit.target, kit.data)}
        busy={busy}
      />
    ),
  };
}

function AssetRow({ asset, doc, replace }: { asset: Asset; doc: string; replace: () => void }) {
  const [src, setSrc] = useState(asset.src);
  const [status, setStatus] = useState<"ready" | "busy" | "copied" | "failed">("ready");
  useEffect(() => {
    if (asset.kind === "diagram") {
      void diagram(asset.code, doc).then(setSrc, () => setStatus("failed"));
    }
  }, [asset, doc]);
  async function copyImage() {
    setStatus("busy");
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png(asset, doc) })]);
      setStatus("copied");
      replace();
    } catch {
      setStatus("failed");
    }
  }
  return (
    <li>
      {src && <img src={src} alt="" />}
      <div>
        {markerFor(asset)}
        <button onClick={copyImage} disabled={status === "busy"}>
          {status === "copied" ? <Check aria-label="Copied" /> : <Copy />}
          Copy image
        </button>
        {status === "busy" && <small role="status">Copying…</small>}
        {status === "failed" && <p role="alert">Check the source and clipboard access, then try again.</p>}
      </div>
    </li>
  );
}

function PasteKit({
  path,
  data,
  repeat,
  close,
  busy,
}: {
  path: string;
  data: CopyResult;
  repeat: () => void;
  close: () => void;
  busy: boolean;
}) {
  const [image, setImage] = useState(false);
  useEffect(() => {
    if (!busy) setImage(false);
  }, [busy]);
  return (
    <aside className="kit" aria-label="Paste kit">
      <div className="row">
        <h2>Paste kit</h2>
        <button aria-label="Close paste kit" onClick={close}>
          <X />
        </button>
      </div>
      <p role="status">
        {image ? "Image copied. Paste it over its marker." : "Text copied. Paste it into your page first."}
      </p>
      <button className="secondary" disabled={busy} onClick={repeat}>
        <Copy />
        Copy the text again
      </button>
      {!!data.assets.length && (
        <>
          <p>Replace each marker with its image. Copying an image replaces the text on your clipboard.</p>
          <ol>
            {data.assets.map((asset) => (
              <AssetRow
                key={JSON.stringify(asset)}
                asset={asset}
                doc={path}
                replace={() => setImage(true)}
              />
            ))}
          </ol>
        </>
      )}
      {data.notes.map((note, index) => (
        <p key={index} data-level={note.level}>
          {note.message}
        </p>
      ))}
    </aside>
  );
}
