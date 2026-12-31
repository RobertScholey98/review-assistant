import { useRef, useState } from "react";
import { RevisionLink } from "./RevisionLink";
import { Button } from "@/components/ui/button";
import type { PartAction, RequestPart } from "../../core/requests/types";
import type { ItemId, ReviewView } from "../../core/types";
import { useSends } from "../feedback/chainActions";
import { seenIn } from "../feedback/conversation";
import type { Progress } from "./Changes";
import { HistoryButton } from "../history/History";
import { notMade, useUnsaved } from "../closing";
import { madeLine, madeNotice } from "../notice";

const states: Record<string, string> = {
  pending: "Pending",
  planning: "Planning",
  accepted: "Queued",
  queued: "Queued",
  preparing: "Preparing",
  dispatching: "Sending",
  working: "Working",
  held: "Blocked",
  attention: "Needs inspection",
  unknown: "Delivery uncertain",
  unsent: "Not sent",
  done: "Review result",
  cancelled: "Cancelled",
  legacy: "Review earlier work",
  failed: "Failed",
  stale: "Selection changed",
};
const outcomes = {
  changed: "Change reported",
  satisfied: "Already satisfied",
  unchanged: "No change",
  partial: "Partly complete",
  question: "Question",
  unable: "Unable to complete",
};
export const stateOf = (p: RequestPart) =>
  p.state === "resolved"
    ? "Resolved"
    : p.state === "withdrawn"
      ? "Withdrawn"
      : p.state === "superseded"
        ? "Regrouped"
        : (states[p.delivery] ?? "Check delivery");
export function targetName(review: ReviewView, item: ItemId) {
  return review.items.find((i) => i.id === item)?.title ?? item;
}
type Edit = "target" | "split" | "merge" | "follow_up" | "resolve" | "withdraw";
type Detail = PartAction extends infer A
  ? A extends PartAction
    ? Omit<A, "key" | "expected" | "kind" | "comparison" | "operation">
    : never
  : never;

export function PartControls({
  progress,
  part: p,
  parts,
  atItem,
  resolutionOnly,
}: {
  progress: Pick<Progress, "review" | "api" | "item" | "refresh" | "chain" | "activity" | "showNotice">;
  part: RequestPart;
  parts: readonly RequestPart[];
  atItem?: ItemId;
  resolutionOnly?: boolean;
}) {
  const { review, api } = progress;
  const [mode, setMode] = useState<Edit>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [chosen, choose] = useState(() => p.targets.flatMap((t) => (t.current ? [{ item: t.item, revision: t.current }] : [])));
  const [pieces, split] = useState(p.quote);
  const [why, reason] = useState("");
  useUnsaved((mode === "resolve" && why.trim() !== "") || (mode === "split" && pieces !== p.quote));
  const sends = useSends(review.review.id);
  const draft = "follow " + p.key + " " + (atItem ?? "");
  const [words, write] = useState(() => sends.drafts.get(draft) ?? "");
  const sending = useRef(false);
  const operation = useRef<{ id: string; payload: string }>(undefined);
  const stopped = ["done", "legacy", "cancelled", "failed"].includes(p.delivery);
  const pending = p.delivery === "pending";
  const open = p.state === "open";
  const siblings = parts.filter((other) => other.key !== p.key && other.seq === p.seq && other.state !== "superseded");
  const readonly = !!review.review.settledAt || !api || !review.requestBasis;
  const report = p.report;
  const begin = (edit: Edit) => {
    setMode(edit);
    setError("");
  };
  async function apply(detail: Detail) {
    if (sending.current || !api || !review.requestBasis) return;
    const payload = JSON.stringify([detail, p.expected, review.requestBasis]);
    if (operation.current?.payload !== payload) operation.current = { id: crypto.randomUUID(), payload };
    sending.current = true;
    setBusy(true);
    setError("");
    setNote("");
    try {
      const response = await api.act(review.review.id, {
        ...detail,
        kind: "part",
        key: p.key,
        operation: detail.action === "follow_up" ? sends.delivery.attempt(draft, { action: "follow_up" }).operation : operation.current.id,
        expected: p.expected,
        comparison: review.requestBasis,
      });
      const refused = notMade(response);
      if (refused) return setError(refused.message);
      // Made all the same. The refresh below usually draws this part anew, so the review's notice says it where there is one.
      if (!response.ok) {
        if (progress.showNotice) progress.showNotice(madeNotice(response.error, review.review.id));
        else setNote(madeLine(response.error));
      }
      operation.current = undefined;
      if (detail.action === "follow_up" && sends.drafts.get(draft) === words) {
        sends.delivery.write(draft, "");
        write("");
      }
      setMode(undefined);
      progress.refresh();
    } catch {
      setError("Couldn’t confirm this decision. Refresh to check the request.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  const input = "w-full rounded border border-border bg-card p-2 text-sm";
  const possibleFix =
    report?.outcome === "changed" &&
    report.commits.length > 0 &&
    report.reply !== null &&
    p.targets.length === 1 &&
    !p.earlier?.length &&
    !siblings.some((s) => s.evidenceCommits?.some((sha) => report.commits.includes(sha)));
  return (
    <section className="grid min-w-0 gap-1.5 border-t border-border py-2 text-sm wrap-anywhere" data-part={p.key}>
      <header className="flex flex-wrap items-baseline justify-between gap-1">
        <span className="font-semibold">{p.label}</span>
        {!resolutionOnly && <span className="text-xs text-fg-muted">
          {p.key} · {stateOf(p)}
        </span>}
      </header>
      {!resolutionOnly && p.origin === "message" && open && <span className="text-xs text-fg-muted">Kept together as one request</span>}
      {p.label !== p.quote && <blockquote className="border-l-2 border-border pl-2">{p.quote}</blockquote>}
      <div className="flex flex-wrap items-center gap-1 text-xs">
        {p.targets.length ? (
          p.targets.map((t) => (
            <Button key={t.item} variant="ghost" size="xs" onClick={() => progress.item(t.item)}>
              {targetName(review, t.item)}
              {t.current !== t.revision && t.revision !== null && " · linked at v" + t.revision}
            </Button>
          ))
        ) : (
          <span className="text-fg-muted">No item linked</span>
        )}
        {!resolutionOnly && p.assignment != null && (
          <Button variant="ghost" size="xs" onClick={() => progress.activity({ kind: "assignment", id: p.assignment! })}>
            Writer details
          </Button>
        )}
      </div>
      {api &&
        p.earlier?.map(
          (t, i) => t.revision && <RevisionLink key={i} api={api} review={review.review.id} item={t.item} revision={t.revision} />,
        )}
      {report && (
        <div className="grid gap-1" data-part-result={report.outcome}>
          <p>
            <strong>{outcomes[report.outcome]}</strong> · {report.reason}
          </p>
          {report.reply === null && <p className="text-xs text-fg-muted">Recovered report · no writer message</p>}
          {report.reply != null && report.replyChain && report.replyChain !== p.chain && (
            <Button size="xs" variant="ghost" onClick={() => progress.chain(report.replyChain!, report.reply!)}>
              Writer reply · Comment {report.replyChain}, message {report.reply}
            </Button>
          )}
          {(p.evidenceCommits ?? report.commits).map((sha) => {
            const assignment = review.coordination?.assignments.find((a) => a.id === report.assignment);
            const path = assignment?.requests.find((r) => r.chain === p.chain && r.seq === p.seq)?.commitFiles?.[sha]?.[0];
            return (
              <div key={sha} className="flex items-center gap-2 text-xs font-mono">
                {sha.slice(0, 10)}
                {api && path && (
                  <HistoryButton
                    label="View patch"
                    api={api}
                    review={review.review.id}
                    path={path}
                    commit={sha}
                    onSaved={progress.refresh}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
      {!readonly && (
        <fieldset disabled={busy} className="grid min-w-0 gap-2">
          {!mode ? (
            <div className="flex flex-wrap gap-1">
              {open && stopped && (
                <Button size="xs" data-part-resolve onClick={() => begin("resolve")}>
                  {possibleFix ? "Check change" : "Resolve"}
                </Button>
              )}
              {resolutionOnly && !stopped && <span className="text-xs text-fg-muted">{stateOf(p)}</span>}
              {!resolutionOnly && <>
              {open && (pending || p.batch != null) && (
                <Button variant="outline" size="xs" onClick={() => begin("withdraw")}>
                  Withdraw
                </Button>
              )}
              {open && (pending || stopped) && (
                <>
                  <Button size="xs" variant="ghost" onClick={() => begin("target")}>
                    Link items
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => begin("split")}>
                    Split
                  </Button>
                  {!!siblings.length && siblings.every((s) => s.state === "open") && (
                    <Button variant="ghost" size="xs" onClick={() => begin("merge")}>
                      Merge
                    </Button>
                  )}
                </>
              )}
              {!open && p.state !== "superseded" && (
                <Button size="xs" onClick={() => void apply({ action: "reopen" })}>
                  Reopen
                </Button>
              )}
              {["withdraw", "resolve", "reopen"].includes(p.last) && (
                <Button variant="ghost" size="xs" onClick={() => void apply({ action: "undo" })}>
                  Undo {p.last}
                </Button>
              )}
              {review.ownership !== "peer" && p.state !== "withdrawn" && (
                <Button variant="ghost" size="xs" data-part-follow onClick={() => begin("follow_up")}>
                  Follow up
                </Button>
              )}
              </>}
            </div>
          ) : (
            <>
              {mode === "resolve" && (
                <>
                  <p>
                    Resolve only {p.key} across{" "}
                    {p.targets.length ? p.targets.map((t) => targetName(review, t.item)).join(", ") : "the unplaced request"}. Item
                    approvals stay separate. Split first to accept less.
                  </p>
                  <textarea
                    className={input}
                    aria-label="Resolution note"
                    maxLength={1200}
                    placeholder="Optional review note"
                    value={why}
                    onChange={(e) => reason(e.target.value)}
                  />
                  <Button size="xs" data-part-confirm onClick={() => void apply({ action: "resolve", reason: why.trim() || undefined })}>
                    {possibleFix ? "Accept this fix only" : "Resolve this part"}
                  </Button>
                </>
              )}
              {mode === "withdraw" && (
                <Button size="xs" onClick={() => void apply({ action: "withdraw" })}>
                  Withdraw only {p.key}
                </Button>
              )}
              {mode === "target" && (
                <>
                  <p>Choose all affected items. Clear the selection to keep it unplaced.</p>
                  <div className="max-h-picker overflow-y-auto">
                    {review.items.map((i) => (
                      <label key={i.id} className="flex items-center gap-2 py-1">
                        <input
                          type="checkbox"
                          checked={chosen.some((t) => t.item === i.id)}
                          disabled={!i.sourceRevision}
                          onChange={(e) =>
                            choose(
                              e.target.checked
                                ? [...chosen, { item: i.id, revision: i.sourceRevision! }]
                                : chosen.filter((t) => t.item !== i.id),
                            )
                          }
                        />
                        {i.title}
                      </label>
                    ))}
                  </div>
                  <Button size="xs" onClick={() => void apply({ action: "target", items: chosen })}>
                    Save links
                  </Button>
                </>
              )}
              {mode === "split" && (
                <>
                  <p>Put each exact phrase on a separate line, in order. Each part keeps the original message and shared conditions.</p>
                  <textarea
                    className={input}
                    rows={4}
                    aria-label="Request phrases"
                    value={pieces}
                    onChange={(e) => split(e.target.value)}
                  />
                  <Button
                    size="xs"
                    onClick={() =>
                      void apply({
                        action: "split",
                        parts: pieces
                          .split("\n")
                          .map((s) => s.trim())
                          .filter(Boolean)
                          .map((quote) => ({ label: quote.slice(0, 90), quote })),
                      })
                    }
                  >
                    Split without sending
                  </Button>
                </>
              )}
              {mode === "merge" && (
                <Button
                  size="xs"
                  onClick={() => void apply({ action: "merge", others: siblings.map(({ key, expected }) => ({ key, expected })) })}
                >
                  Group all {siblings.length + 1} parts of this message
                </Button>
              )}
              {mode === "follow_up" && (
                <>
                  <p>New change request for {p.key}. The original decision stays in history.</p>
                  <textarea
                    className={input}
                    aria-label="Follow-up request"
                    maxLength={4000}
                    value={words}
                    onChange={(e) => {
                      write(e.target.value);
                      sends.delivery.write(draft, e.target.value);
                    }}
                  />
                  <Button
                    size="xs"
                    disabled={!words.trim()}
                    onClick={() => void apply({ action: "follow_up", text: words.trim(), item: atItem, seen: seenIn(review) })}
                  >
                    Add to pending
                  </Button>
                </>
              )}
              <Button variant="ghost" size="xs" onClick={() => setMode(undefined)}>
                Cancel
              </Button>
            </>
          )}
        </fieldset>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      {note && (
        <p role="status" className="text-xs text-fg-muted">
          {note}
        </p>
      )}
    </section>
  );
}
