import { spawn } from "node:child_process";
import { desktopEnvironment } from "../confluence/environment.js";
import { UsageError } from "./usage.js";

function run(command: string, args: string[], input: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "ignore", "ignore"], env: desktopEnvironment() });
    const failed = () => reject(new UsageError(`Could not use ${command} to write to the clipboard. Use the copy button in the app instead.`));
    child.on("error", failed);
    child.on("close", (code) => (code === 0 ? resolve() : failed()));
    child.stdin.on("error", failed);
    child.stdin.end(input);
  });
}

/** JavaScript for Automation. The document arrives on stdin, so it is never part of the script. */
const MAC_SCRIPT = `
ObjC.import("AppKit");
const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
const { html, text } = JSON.parse($.NSString.alloc.initWithDataEncoding(input, $.NSUTF8StringEncoding).js);
const board = $.NSPasteboard.generalPasteboard;
board.clearContents;
if (html) board.setStringForType($(html), $.NSPasteboardTypeHTML);
board.setStringForType($(text), $.NSPasteboardTypeString);
`;

/** Puts formatted text on the system clipboard, with plain text beside it where the platform allows both. */
export async function writeClipboard(html: string, text: string): Promise<void> {
  if (process.platform === "darwin") {
    return run("osascript", ["-l", "JavaScript", "-e", MAC_SCRIPT], JSON.stringify({ html, text }));
  }
  if (process.platform === "linux") {
    const isWayland = Boolean(process.env["WAYLAND_DISPLAY"]);
    const type = html ? "text/html" : "text/plain";
    const [command, args] = isWayland
      ? (["wl-copy", ["--type", type]] as const)
      : (["xclip", ["-selection", "clipboard", "-t", type]] as const);
    return run(command, [...args], html || text);
  }
  throw new UsageError("Copying from the terminal works on macOS and Linux. Use the copy button in the app instead.");
}
