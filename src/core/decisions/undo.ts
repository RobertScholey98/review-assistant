import type { Store } from "../store";
import type { Origin } from "../sync/client";
import type { ChainN, ReviewId } from "../types";
import type { FileDecision, ItemDecision, Read } from "./history";

/**
 * The shortcut advances to another item. Its brief Undo restores the whole
 * gesture, including the questions and file selections it changed. A later
 * "Reopen item" deliberately leaves those independent decisions alone.
 * Keep only the last gesture per review, in this process. All actual decisions
 * and their reversals still go through the ordinary transaction and journal.
 * `read` is what the approval was made on. A decision the undo puts back keeps
 * what was read for it, because it holds for that version and not for this one.
 * `kept` holds a file's mark from before decisions were stored, which has no row
 * to put back. The undo stores it as the decision it stood for.
 */
export function beforeApproval(
  store: Store,
  id: ReviewId,
  read: Read,
  { decision, files, kept }: { readonly decision: ItemDecision; readonly files: readonly FileDecision[]; readonly kept: ReadonlyMap<string, FileDecision> },
  questions: readonly ChainN[],
  at: string,
) {
  const { decisions } = store;
  const { item } = decision;
  const verdict = store.verdicts(id).get(item);
  const earlier = (kind: "item" | "file", subject: string) =>
    ({ read: decisions.provenance(id, kind, subject)?.read ?? null, restores: decisions.sequence(id, kind, subject) });
  const prior = decisions.item(id, item);
  const priorMade = earlier("item", item);
  // An approval with no fingerprint and no decision is held to the code each revision of its item named. See `listings`.
  const named = () => JSON.stringify(store.revisions(id, item).map(({ n, describedRev }) => [n, describedRev]));
  const code = verdict?.rev === null && !prior?.approved ? named() : null;
  const touched = files.map(file => ({ file, before: decisions.file(id, file.path), made: earlier("file", file.path) }));
  const answers = questions.map(n => ({ n, seq: store.chain(id, n)?.facts.entries.at(-1)?.seq }));
  const closed = store.threads(id).filter(t => t.item === item && t.state !== "closed")
    .map(({ n, state, closedAt, threadId }) => ({ n, state, closedAt, threadId }));

  return (expected: string) => {
    const versions = touched.map(({ file }) => decisions.sequence(id, "file", file.path));
    const expires = Date.now() + 60_000;
    /**
     * Whether the undo can still be done: it has not expired, and nothing it would put back was changed since the
     * approval. A file's selection that was decided again, a question that was answered or reopened, and a thread that
     * was opened again each belong to a later decision, which an undo must not take away.
     */
    const holds = (): boolean => {
      if (Date.now() > expires || touched.some(({ file }, i) => decisions.sequence(id, "file", file.path) !== versions[i])) return false;
      for (const { n, seq } of answers) {
        const chain = store.chain(id, n);
        if (!chain || chain.goneAt || chain.facts.approvedAt !== at || chain.facts.entries.at(-1)?.seq !== seq) return false;
      }
      for (const { n, threadId } of closed) {
        const row = store.thread(id, n);
        if (!row || row.threadId !== threadId || row.state !== "closed" || row.closedAt !== at) return false;
      }
      return true;
    };
    return {
      item, expected, expires, holds,
      /** The caller checks the current item, decision sequence and Git comparison first. */
      restore(now: string, origin: Origin | undefined): boolean {
        if (!holds()) return false;

        // An author who stamped the item's words again since has written over the only record of the code such an approval
        // was given for. The stamp withdraws one that stands, so one that would stand again stays withdrawn.
        if (verdict && (code === null || code === named())) store.setVerdict(id, item, verdict.rev, verdict.at);
        else store.clearVerdict(id, item);
        // With nothing to put back, the row is a withdrawal of what the approval was made on, sent with the undo's token.
        const shown = { ...read, token: expected };
        decisions.record(id, prior?.comparison ?? read.comparison, now, prior ?? { ...decision, approved: false },
          prior ? { ...priorMade, origin } : { read: shown, origin });
        for (const { file, before, made } of touched) {
          const mark = before ? undefined : kept.get(file.path);
          if (mark) {
            decisions.record(id, read.comparison, now, mark, { read: null, origin });
            continue;
          }
          decisions.record(id, before?.comparison ?? read.comparison, now, before ?? { ...file, value: [], anchors: [] },
            before ? { ...made, origin } : { read: { ...shown, hash: file.fingerprint }, origin });
        }
        for (const { n } of answers) store.setChainApproved(id, n, null);
        for (const { n, state, closedAt } of closed) store.updateThread(id, n, { state, closedAt });
        return true;
      },
    };
  };
}

export type ApprovalUndo = ReturnType<ReturnType<typeof beforeApproval>>;
