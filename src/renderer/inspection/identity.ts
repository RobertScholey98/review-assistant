import type { FileChange } from "../../core/types";

export const modifier = typeof navigator !== "undefined" && /Macintosh/.test(navigator.userAgent) ? "Option" : "Alt";

export function fileCategory(change: FileChange) {
  if (change.status === "renamed") {
    return change.from && directory(change.from) !== directory(change.path) ? "Moved" : "Renamed";
  }
  return change.status === "deleted" ? "Deleted" : change.status === "added" ? "Added" : "Modified";
}

const directory = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);
export const filename = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Keep enough parent directories to distinguish e.g. two settings/index.ts tabs. */
export function tabPath(path: string, paths: readonly string[]) {
  const parts = path.split("/");
  let label = parts.pop()!;
  while (parts.length && paths.some(other => other !== path && (other === label || other.endsWith("/" + label)))) {
    label = parts.pop() + "/" + label;
  }
  return label;
}

/** Keep the end of long numbered filenames visible as the stem contracts. */
export function nameParts(path: string) {
  const name = Array.from(filename(path));
  const cut = name.length > 14 ? name.length - 8 : name.length;
  return { folder: directory(path), stem: name.slice(0, cut).join(""), tail: name.slice(cut).join("") };
}
