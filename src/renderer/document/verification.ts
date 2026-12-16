import type { ReviewView } from "../../core/types";
import { selectedTest, testLabel } from "../verification/status";

/** TestRef names an example, never a run. Show the same suite Tests will
 * select, without claiming it exercised this example or certified the tip. */
export function suiteEvidence({ git, tests = [] }: Pick<ReviewView, "git" | "tests">) {
  const suite = selectedTest(tests);
  if (!suite) return "Suite results unknown";
  const { run, plan, failure } = suite;
  const label = testLabel(suite);
  const head = run?.revision.head;
  const revision = head?.slice(0, 8);
  const stale = run && (run.changedDuringRun || suite.stale.length || (git.kind === "ok" && head !== git.tipSha));
  const outcome = run && (git.kind !== "ok" || label === "Unknown") ? "Revision unverified"
    : stale ? "Out of date"
    : run?.revision.uncommitted && label === "Local pass" ? "Passed with local edits"
    : label;
  const unresolved = failure && (failure.run !== run?.id || (outcome !== "Failed" && outcome !== "Timed out"));
  return ["Suite " + plan, outcome, revision, unresolved && "Unresolved failure at " + failure.head.slice(0, 8),
    tests.length > 1 && "+" + (tests.length - 1) + " more"].filter(Boolean).join(" · ");
}
