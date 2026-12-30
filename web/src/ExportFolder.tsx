import { useState } from "react";
import { FileArchive, FolderDown } from "lucide-react";
import { exportApi } from "./api";
import { message } from "./model";
import { saveEverything } from "./proof";

const leftOutNote = (count: number) => (count ? ` Left out ${count === 1 ? "1 linked file" : count + " linked files"}: missing, or outside this folder.` : "");

function download(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  // The browser reads the file after the click.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Two ways to take a folder out of Galley. Both leave the docs here as they are. */
export function ExportFolder({ root, path }: { root: string; path: string }) {
  const [busy, setBusy] = useState<"" | "zip" | "folder">("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const folder = path.replace(/\/$/, "");
  async function run(kind: "zip" | "folder") {
    setBusy(kind);
    setNotice("");
    setError("");
    try {
      await saveEverything(root, (doc) => doc === folder + ".md" || doc.startsWith(folder + "/"));
      if (kind === "zip") {
        const { file, leftOut } = await exportApi.zip(path);
        download(file, folder.split("/").pop() + ".zip");
        setNotice("ZIP file ready in your browser’s downloads." + leftOutNote(leftOut));
      } else {
        const { path: saved, leftOut } = await exportApi.folder(path);
        setNotice(`Saved to ${saved}.` + leftOutNote(leftOut));
      }
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy("");
    }
  }
  return (
    <div className="export-folder" role="group" aria-label="Export as Markdown">
      <div className="folder-actions">
        <button className="secondary" disabled={!!busy} onClick={() => run("zip")}>
          <FileArchive />{busy === "zip" ? "Exporting…" : "Download ZIP"}
        </button>
        <button className="secondary" disabled={!!busy} onClick={() => run("folder")}>
          <FolderDown />{busy === "folder" ? "Exporting…" : "Save to Downloads"}
        </button>
      </div>
      <small>Exports the Markdown files with their pictures.</small>
      <p role="status">{notice}</p>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
