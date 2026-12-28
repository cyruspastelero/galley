import { homedir } from "node:os";
import { join } from "node:path";

/** Outside every docs folder, so nothing that can write a doc can change what Galley trusts. */
export function configFolder(): string {
  return join(process.env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config"), "galley");
}
