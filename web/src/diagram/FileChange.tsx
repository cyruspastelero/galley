import { useState } from "react";
import type { Place } from "./fence";

interface FileChangeProps {
  place: Place;
  isChanged: boolean;
  text: string;
  keep: () => void;
  take: () => void;
}

/** The way out when a diagram cannot be saved from here. */
export function CopyText({ text }: { text: string }) {
  const [copied, setCopied] = useState("");
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setCopied("Copied."),
      () => setCopied("Could not copy. Open the text, select it and copy it from there."),
    );
  return (
    <>
      <button onClick={() => void copy()}>Copy text</button> {copied}
    </>
  );
}

/** Says when somebody else changed the same diagram, and never decides which version stays. */
export function FileChange({ place, isChanged, text, keep, take }: FileChangeProps) {
  if (place.state === "here" || (place.state === "changed" && !isChanged)) return null;
  if (place.state === "changed") {
    return (
      <div role="alert">
        This diagram was changed in the file while you were editing it. Keep your version or use the file’s? <button onClick={keep}>Keep mine</button>
        <button onClick={take}>Use the file’s</button>
      </div>
    );
  }
  return (
    <div role="alert">
      {place.state === "gone" ? "This diagram is no longer in the doc." : "The doc has changed, and it is not clear which of its diagrams this is."} Copy your diagram’s text
      to put it back by hand. <CopyText text={text} />
    </div>
  );
}
