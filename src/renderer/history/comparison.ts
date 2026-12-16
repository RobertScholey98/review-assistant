import type { ChangeHistory, HistoryPoint, HistoryQuery } from "../../core/history/types";
import { fileCategory } from "../inspection/identity";

export const short = (sha: string) => sha.slice(0, 9);

export function approval(point: HistoryPoint) {
  return point.kind === "item" ? "Item approval" : point.kind === "block" ? "Block approval" : "File approval";
}

/** Keep the service's actual endpoints. An approval at the tip needn't be the start of the comparison. */
export function revisions(history: ChangeHistory) {
  const { from, to, head, reverse, selected, points } = history;
  const start = points.find(p => p.sha === from);
  return {
    from: selected ? reverse ? "Selected" : "Parent" : start ? approval(start) : "Comparison base",
    to: selected ? reverse ? "Parent" : "Selected" : "Current",
    points: points.filter(p => p.sha === from || p.sha === to || p.sha === head),
  };
}

/** Never infer applicability from a readable inverse, a lack of overlap or an earlier preview. */
export function comparison(history: ChangeHistory, query: HistoryQuery) {
  const { selected, commits, reverse, revert, files, diff, path } = history;
  const commit = commits.find(c => c.sha === selected);
  const change = files.find(f => f.path === diff?.path);
  const refused = revert && "reason" in revert ? revert.reason : undefined;
  const confirmation = reverse && query.reverse && path === query.path && commit && selected === query.commit &&
    history.from === selected && change && revert && "token" in revert && revert.token
    ? { path, commit: commit.sha, token: revert.token } : undefined;
  const mode = reverse ? confirmation ? "preview" : "blocked" : commit ? "commit" : "total";
  const reason = refused || (mode === "blocked" ? "This inverse has no valid preview. Check the change again before reverting." : undefined);
  return { mode, commit, change, confirmation, reason } as const;
}

export function fileChoices({ files }: ChangeHistory) {
  return files.map(file => ({
    value: file.path,
    label: [fileCategory(file), file.binary ? "binary" : undefined, file.from ? file.from + " → " + file.path : file.path]
      .filter(Boolean).join(" · "),
  }));
}

/** A rename changes direction in the inverse. Select by the common name accepted by either comparison. */
export function switchDirection(history: ChangeHistory): HistoryQuery {
  return { path: history.path, commit: history.selected, reverse: !history.reverse, file: history.diff?.path };
}
