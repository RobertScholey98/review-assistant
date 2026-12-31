import { useState } from "react";
import { ArrowRight, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { roundWords } from "../../core/machines";
import { agentLabel, progressLabel } from "./labels";
import { chainCounts, FILTER_LABEL, type ChainFilter } from "../commentsPage";
import { returnedWork } from "../navigation/handback";
import { roundGroups } from "../chainPage";
import { BatchSharing } from "../feedback/SharedQuestions";
import type { Progress } from "./Changes";
import { pendingEntries, retryPlanning } from "./model";
import { commentLabel } from "./work";
import { checkBatch, useBatch } from "./useBatch";
import { useRefusal } from "../workspace/outcomes";
import { notMade } from "../closing";
import { MADE_TITLE, madeLine } from "../notice";

export function Pending({ progress: p, compact }: { progress: Progress; compact: boolean }) {
  const { review, api } = p;
  const batch = useBatch(review);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // The dialog can close and the review be left while the batch is on its way.
  const refusal = useRefusal(review.review.id, p.showNotice);
  const refuse = (why: string) => {
    refusal("Couldn't send the round", why, () => setError(why));
    return false;
  };
  const pending = pendingEntries(review);
  const count = pending.length;
  const retry = retryPlanning(review);
  const retryAll = retry && !retry.only && !retry.plan;
  if (!count && !notice && !error) return null;
  const send = () => batch.send(async (key) => {
    if (!api) return false;
    setError("");
    setNotice("");
    try {
      const blocked = await checkBatch(api, review.review.id, key);
      if (blocked) return refuse(progressLabel(blocked));
      const r = await api.act(review.review.id, { kind: "send_round", operation:crypto.randomUUID(),batchToken: review.batchToken });
      const refused = notMade(r);
      if (refused) return refuse(progressLabel(refused.message));
      if (r.ok) setNotice("Requests sent. Updates appear in Activity.");
      // Sent all the same, so the batch is not offered again. The review is read again below.
      else refusal(MADE_TITLE, r.error.message, () => setNotice(madeLine(r.error)), "info");
      return true;
    } catch {
      return refuse("Couldn’t confirm the send. Check Writer details before trying again.");
    } finally {
      p.refresh();
    }
  });
  return (
    <section className="grid min-w-0 gap-2 border-t border-border pt-3" data-pending-review>
      {count > 0 && <>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">Pending requests · {count}</h3>
          {api && <Button onClick={() => void send()} disabled={batch.busy || !!batch.blocked} data-status-send>
            <Send aria-hidden />{review.batchPlanning?.state === "planning" ? "Planning…" : retryAll ? "Retry planning" : "Send changes"}
          </Button>}
        </div>
        {(review.ownership !== "peer") && <p className="text-xs text-fg-muted">
          {review.orchestrator && <>Planning with {agentLabel(review.orchestrator)}. </>}
          The writer can commit fixes locally on <code>{review.review.tip}</code>. Later requests stay pending.
        </p>}
        {review.batchPlanning?.state === "failed" && <p role="alert" className="text-warning wrap-anywhere">{progressLabel(review.batchPlanning.problem)}</p>}
        <BatchSharing review={review} requests={pending} />
        {batch.blocked && <p className="text-warning">{batch.blocked}</p>}
        <details open={!compact && count <= 4}>
          <summary className="cursor-pointer rounded-sm text-xs text-fg-muted focus-visible:outline-2 focus-visible:outline-ring">
            Send together across the whole review{compact && " · You can continue without sending"}
          </summary>
          {roundGroups(pending).map((group) => <div key={group.key} className="mt-2 grid min-w-0 gap-1">
            <h4 className="text-xs font-medium text-fg-muted">{progressLabel(group.title)}</h4>
            {group.chains.map(row => {
              const seq = "seq" in row && typeof row.seq === "number" ? row.seq : undefined;
              return <Button key={row.chain + "/" + seq} variant="ghost" size="choice" onClick={() => p.chain(row.chain, seq)} data-pending-chain={row.chain}>
                <span className="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere">
                  <span className="block text-xs font-normal text-fg-muted">{commentLabel({ chain: row.chain, seq: seq ?? 1 })}</span>
                  {progressLabel(row.words)}
                </span><ArrowRight aria-hidden />
              </Button>;
            })}
          </div>)}
        </details>
      </>}
      {error && <p role="alert" className="text-danger">{error}</p>}
      {notice && <p role="status" className="text-fg-muted">{notice}</p>}
    </section>
  );
}

export function Conversations({ progress: p, comments, compact }: {
  progress: Progress; comments: (filter: ChainFilter) => void; compact: boolean;
}) {
  const { review } = p;
  const counts = chainCounts(review);
  if (!counts.all) return null;
  const titles = new Map(review.items.map((i) => [i.id, progressLabel(i.title)]));
  const pending = new Set(review.rounds.open.map((r) => r.chain));
  const work = returnedWork(review);
  const outstanding = [...review.chains, ...review.itemChains].filter((c) => !pending.has(c.n));
  return (
    <section className="grid min-w-0 gap-2 border-t border-border pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="mr-auto font-semibold">Comments across this review</h3>
        {(["waiting", "working", "open", "all"] as const).filter((filter) => counts[filter]).map((filter) => (
          <Button key={filter} size="xs" variant="outline" onClick={() => comments(filter)}>{FILTER_LABEL[filter]} · {counts[filter]}</Button>
        ))}
      </div>
      {!compact && (["question", "fix", "waiting", "working", "open"] as const).map((state) => {
        const chains = outstanding.filter((c) => (c.ask?.clarification ? "question" : work.get(c.n)?.kind ?? c.state) === state);
        const label = { question: "Needs your reply", fix: "Fixes to check", waiting: "Replies to review", working: "In progress", open: "Open conversations" }[state];
        return chains.length > 0 && <details key={state} open={state !== "working" && state !== "open" && chains.length <= 4}>
          <summary className="cursor-pointer rounded-sm py-1 font-medium focus-visible:outline-2 focus-visible:outline-ring">{label} · {chains.length}</summary>
          {chains.map(({ n, anchor, entries, ask }) => {
            const seq = ask?.clarification?.reply ?? work.get(n)?.request.replySeq;
            const latest = seq ? entries.find(e => e.seq === seq) : entries.at(-1);
            const title = anchor.kind === "review" ? "Whole review" : titles.get(anchor.item) ?? "Removed item";
            const recovered = latest?.kind === "reply" && review.coordination?.assignments.some((a) =>
              a.requests.some((r) => r.recovered && r.chain === n && r.replySeq === latest.seq));
            const kind = recovered ? "Recovered reply" : state === "fix" ? "Fix" : latest?.kind === "ask" ? "Question" : latest?.kind === "request" ? "Request" : latest?.kind === "reply" ? "Reply" : "Comment";
            return <Button variant="ghost" size="choice" key={n} onClick={() => p.chain(n, latest?.seq)} data-status-chain={n}>
              <span className="min-w-0 flex-1 wrap-anywhere">
                <span className="block text-xs font-normal text-fg-muted">Comment {n} · {kind === "Comment" ? "" : kind + " · "}{title}</span>
                {roundWords(progressLabel((state === "fix" ? work.get(n)?.request.text : latest?.text) ?? ""))}
              </span>
              <ArrowRight aria-hidden />
            </Button>;
          })}
        </details>;
      })}
    </section>
  );
}
