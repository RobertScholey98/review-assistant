import { homedir } from "node:os";
import { join } from "node:path";

// The app and the developer harness agree on the same isolated Mac profile.
// Never inherit the installed CLI's REVIEW_HOME or its database.
export function rcProfile(env: NodeJS.ProcessEnv = process.env) {
  const root = join(env.HOME || homedir(), "Library", "Application Support", "revdoc-rc-2.1.0");
  const id = env.REVDOC_RC_CASE;
  if (id === undefined) return join(root, "profile");
  if (!/^[a-f0-9]{16}$/.test(id)) throw Error("Invalid disposable case ID");
  return join(root, "cases", id);
}
