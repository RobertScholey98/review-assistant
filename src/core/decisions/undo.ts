import type { Store } from "../store";
import type { ChainN, ReviewId } from "../types";
import type { FileDecision, ItemDecision, ReviewedRevision } from "./history";

/**
 * The shortcut advances to another item. Its brief Undo restores the whole
 * gesture, including the questions and file selections it changed. A later
 * "Reopen item" deliberately leaves those independent decisions alone.
 * Keep only the last gesture per review, in this process. All actual decisions
 * and their reversals still go through the ordinary transaction and journal.
 */
export function beforeApproval(
  store: Store,
  id: ReviewId,
  comparison: ReviewedRevision,
  decision: ItemDecision,
  files: readonly FileDecision[],
  questions: readonly ChainN[],
  at: string,
) {
  const { decisions } = store;
  const { item } = decision;
  const verdict = store.verdicts(id).get(item);
  const prior = decisions.item(id, item);
  const touched = files.map(file => ({ file, before: decisions.file(id, file.path) }));
  const answers = questions.map(n => ({ n, seq: store.chain(id, n)?.facts.entries.at(-1)?.seq }));
  const closed = store.threads(id).filter(t => t.item === item && t.state !== "closed")
    .map(({ n, state, closedAt, threadId }) => ({ n, state, closedAt, threadId }));

  return (expected: string) => {
    const versions = touched.map(({ file }) => decisions.sequence(id, "file", file.path));
    const expires = Date.now() + 60_000;
    return {
      item, expected, expires,
      /** The caller checks the current item, decision sequence and Git comparison first. */
      restore(now: string): boolean {
        if (Date.now() > expires || touched.some(({ file }, i) => decisions.sequence(id, "file", file.path) !== versions[i])) return false;
        for (const { n, seq } of answers) {
          const chain = store.chain(id, n);
          if (!chain || chain.goneAt || chain.facts.approvedAt !== at || chain.facts.entries.at(-1)?.seq !== seq) return false;
        }
        for (const { n, threadId } of closed) {
          const row = store.thread(id, n);
          if (!row || row.threadId !== threadId || row.state !== "closed" || row.closedAt !== at) return false;
        }

        if (verdict) store.setVerdict(id, item, verdict.rev, verdict.at);
        else store.clearVerdict(id, item);
        decisions.record(id, prior?.comparison ?? comparison, now, prior ?? { ...decision, approved: false });
        for (const { file, before } of touched) {
          decisions.record(id, before?.comparison ?? comparison, now, before ?? { ...file, value: [], anchors: [] });
        }
        for (const { n } of answers) store.setChainApproved(id, n, null);
        for (const { n, state, closedAt } of closed) store.updateThread(id, n, { state, closedAt });
        return true;
      },
    };
  };
}

export type ApprovalUndo = ReturnType<ReturnType<typeof beforeApproval>>;
