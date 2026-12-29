import { isAgentName, isLine } from "../core/live.js";
import { finishLiveEdit, startLiveEdit, updateLiveEdit } from "../server/live.js";
import { localPath } from "./locate.js";
import { print, printJson } from "./output.js";
import { UsageError } from "./usage.js";

interface LiveFlags {
  agent?: string;
  line?: string;
  isJson: boolean;
}

export async function live(args: string[], flags: LiveFlags): Promise<void> {
  const [action, target] = args;
  if (args.length !== 2 || !target || !["start", "update", "finish"].includes(action ?? "")) {
    throw new UsageError('Use "galley live start <file> --agent <name>", "galley live update <id>" or "galley live finish <id>".');
  }
  if (action !== "start" && flags.agent !== undefined) throw new UsageError("--agent goes with live start only.");
  if (action === "finish") {
    if (flags.line !== undefined) throw new UsageError("--line goes with live start or live update.");
    await finishLiveEdit(target);
    return flags.isJson ? printJson({ finished: true }) : print("Live edit finished.");
  }
  const line = flags.line === undefined ? undefined : Number(flags.line);
  if (flags.line !== undefined && (!/^[0-9]+$/.test(flags.line) || !isLine(line))) {
    throw new UsageError("Give --line a whole number starting at 1.");
  }
  if (action === "start" && !isAgentName(flags.agent)) {
    throw new UsageError('Give --agent a short name such as "Codex" or "Claude Code".');
  }
  const receipt = action === "start" ? await startLiveEdit(localPath(target), flags.agent!, line) : await updateLiveEdit(target, line);
  if (flags.isJson) return printJson(receipt);
  print(`Live edit ${receipt.id} expires at ${new Date(receipt.expiresAt).toISOString()}.`);
}
