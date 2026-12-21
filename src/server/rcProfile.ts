import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

// The app and the developer harness agree on the same isolated Mac profile.
// Never inherit the installed CLI's REVIEW_HOME or its database.
export function rcProfile(env: NodeJS.ProcessEnv = process.env) {
  const user = env.HOME || homedir();
  if (!isAbsolute(user)) throw Error("Use an absolute home for the release candidate");
  const id = env.REVDOC_RC_CASE;
  if (id !== undefined && !/^[a-f0-9]{16}$/.test(id)) throw Error("Invalid disposable case ID");
  const directory = (parent: string, name: string) => {
    const path = join(parent, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw Error("Expected an isolated RC folder");
    return path;
  };
  const root = directory(join(user, "Library", "Application Support"), "revdoc-rc-2.1.0");
  const home = id === undefined ? directory(root, "profile") : directory(directory(root, "cases"), id);
  for (const name of ["controls", "blobs", "runtime", "electron", "speech"]) directory(home, name);
  for (const name of [
    "review.db",
    "review.db-shm",
    "review.db-wal",
    "api.json",
    "runtime-mode",
    "server.log",
    "case.json",
    "options.json",
    "replay.json",
  ]) {
    const file = lstatSync(join(home, name), { throwIfNoEntry: false });
    if (file && (!file.isFile() || file.nlink !== 1)) throw Error("Expected an isolated RC file");
  }
  return home;
}
