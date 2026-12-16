import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Code } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/spinner";
import { threadsToSettle, type SettleCounts } from "../core/machines";
import type { ReviewId, ReviewSummary } from "../core/types";
import type { Api } from "./api";

/** The review a dialog last asked about, kept while the dialog closes so its words don't vanish under it. */
function useLast(review: ReviewSummary | null): ReviewSummary | null {
  const [last, setLast] = useState(review);
  if (review !== null && review !== last) setLast(review);
  return review ?? last;
}

/** What settling would close, counted from the review as it reads when the dialog opens. */
type Threads = { readonly kind: "reading" } | ({ readonly kind: "read" } & SettleCounts) | { readonly kind: "unread"; readonly message: string };

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * The question before a review is settled, from its card or from the review itself. It says what settling closes, and
 * warns first when an open thread's branch has commits the tip lacks, since settling leaves git as it is. When git gave
 * no reading of a branch it says that instead, so a count of none never reads as every branch merged. `review` is
 * null while the dialog is shut.
 */
export function SettleDialog({ api, review, onClose, onSettled, privateRuntime }: { privateRuntime?: boolean; api: Api; review: ReviewSummary | null; onClose: () => void; onSettled: (id: ReviewId) => void }) {
  const shown = useLast(review);
  const [counts, setCounts] = useState<Threads>({ kind: "reading" });
  const [settling, setSettling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (review === null) return;
    let live = true;
    setCounts({ kind: "reading" });
    setError(null);
    void api.view(review.id).then((r) => {
      if (live) setCounts(r.ok ? { kind: "read", ...threadsToSettle(r.data.threads) } : { kind: "unread", message: r.error.message });
    });
    return () => {
      live = false;
    };
  }, [api, review]);

  const settle = async () => {
    if (review === null || settling) return;
    setSettling(true);
    setError(null);
    const result = await api.act(review.id, { kind: "settle", settled: true });
    setSettling(false);
    if (!result.ok) return setError(result.error.message);
    onSettled(review.id);
    onClose();
  };

  return (
    <Dialog open={review !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="confirm" data-settle-dialog>
        <DialogHeader heading={privateRuntime ? "Archive this review?" : "Settle this review?"} />
        {shown !== null && (
          <DialogBody>
            {/* The warnings arrive once the threads are read. Their box is in the dialog from the start, so a screen reader
                reads them out then, and it is out of the flow while empty, so it leaves no gap above the first line. */}
            <div aria-live="polite" className="grid gap-3 empty:absolute">
              {counts.kind === "read" && counts.unmerged > 0 && (
                <Callout
                  tone="warning"
                  heading={
                    <span data-settle-unmerged>
                      {count(counts.unmerged, "thread")} {counts.unmerged === 1 ? "has a branch that isn't" : "have branches that aren't"} merged into <Code>{shown.tip}</Code>
                    </span>
                  }
                >
                  <p>Settling closes {counts.unmerged === 1 ? "it" : "them"} here and leaves git as it is. Merge what you want to keep, now or later.</p>
                </Callout>
              )}
              {counts.kind === "read" && counts.unchecked > 0 && (
                <Callout tone="warning">
                  <p data-settle-unchecked>
                    Git can't be read just now, so {count(counts.unchecked, "open thread")} {counts.unchecked === 1 ? "has a branch" : "have branches"} that couldn't be checked for work that isn't merged.
                  </p>
                </Callout>
              )}
            </div>
            {privateRuntime ? <>
              <DialogDescription className="wrap-anywhere">
                <span className="font-medium">{shown.title}</span> moves to Archived. Your decisions, messages and notes stay here. Restore it at any time to continue.
              </DialogDescription>
              <p>Archiving skips the completion checks and stops local tests and services. To check readiness and prepare a draft, choose Finish in Run and verify.</p>
              {counts.kind === "reading" && <p className="text-fg-muted" role="status">Checking sessions…</p>}
            </> : <>
            <DialogDescription className="wrap-anywhere">
              <span className="font-medium">{shown.title}</span> moves to Settled. Your approvals stay as you gave them, and git is no longer read for it.
            </DialogDescription>
            <div aria-live="polite">
              {counts.kind === "reading" ? (
                <p className="flex items-center gap-1.5 text-fg-muted" data-settle-threads="reading">
                  <Spinner aria-hidden className="size-3.5" />
                  Reading its threads
                </p>
              ) : counts.kind === "unread" ? (
                <p className="text-fg-muted wrap-anywhere" data-settle-threads="unread">
                  Its threads couldn't be read, so they can't be counted here: {counts.message} Settling still closes every open one.
                </p>
              ) : (
                <p data-settle-threads="read">
                  {counts.open === 0 ? "It has no open threads to close." : `It closes ${count(counts.open, "open thread")} here.`}
                  {counts.told > 0 && ` ${counts.told === 1 ? "One T3 thread is asked to settle itself." : `${counts.told} T3 threads are asked to settle themselves.`}`}
                </p>
              )}
            </div>
            <p className="text-fg-muted">Nothing in git changes. Bring back undoes the settle, and leaves the threads closed.</p>
            </>}
            {error !== null && (
              <Callout tone="danger" heading={privateRuntime ? "Couldn’t archive the review" : "The review wasn't settled"} data-settle-error>
                <p className="wrap-anywhere">{error}</p>
              </Callout>
            )}
          </DialogBody>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="accent" disabled={counts.kind === "reading" || settling} onClick={() => void settle()} data-settle-confirm>
            {settling && <Spinner data-icon="inline-start" aria-hidden />}
            {privateRuntime ? "Archive" : "Settle"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The question before a settled review is deleted. It names the review and says what goes, since nothing brings it
 * back. `review` is null while the dialog is shut.
 */
export function DeleteDialog({ api, review, onClose, onDeleted }: { api: Api; review: ReviewSummary | null; onClose: () => void; onDeleted: (id: ReviewId) => void }) {
  const shown = useLast(review);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (review !== null) setError(null);
  }, [review]);

  const remove = async () => {
    if (review === null || deleting) return;
    setDeleting(true);
    setError(null);
    const result = await api.deleteReview(review.id);
    setDeleting(false);
    if (!result.ok) return setError(result.error.message);
    onDeleted(review.id);
    onClose();
  };

  return (
    <Dialog open={review !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="confirm" data-delete-dialog>
        <DialogHeader heading="Delete this review?" />
        {shown !== null && (
          <DialogBody>
            <DialogDescription className="wrap-anywhere" data-delete-what>
              <span className="font-medium">{shown.title}</span> goes for good: its items, your approvals, its thread records, and each image no other review uses.
            </DialogDescription>
            <p className="text-fg-muted">Deleting a review leaves its branches, worktrees and provider sessions intact.</p>
            {error !== null && (
              <Callout tone="danger" heading="The review wasn't deleted" data-delete-error>
                <p className="wrap-anywhere">{error}</p>
              </Callout>
            )}
          </DialogBody>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={deleting} onClick={() => void remove()} data-delete-confirm>
            {deleting && <Spinner data-icon="inline-start" aria-hidden />}
            Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
