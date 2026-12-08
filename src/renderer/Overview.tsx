import { ArrowRight, CircleCheck, FileSearch } from "lucide-react";
import { Fragment, useState } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Count } from "@/components/ui/count";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Code, Kbd } from "@/components/ui/kbd";
import { PageHeader } from "@/components/ui/page-header";
import { isOpen, tally as tallyOf, tighteningNeeded } from "../core/machines";
import type { ItemId, ReviewView, ThreadMode, ThreadPurpose, ThreadView } from "../core/types";
import { plainProse } from "../core/voice";
import { Composer } from "./Composer";
import { EditReview } from "./EditReview";
import { Meter } from "./Meter";
import { Prose, Section } from "./page";
import { ClosedThreads, ThreadLine, type Act, type OpenBranchDiff } from "./Threads";
import type { ViewerState } from "./Viewer";

const COVER = "Write items for the changed files that no item covers yet, in the chapters they belong to.";
const GENERATE = "Write this review: read the diff, plan its chapters, and write an item for each behaviour or decision.";
/** What the user asks a thread that tightens the review for. It keeps a reading order the review already has. */
const tightenAsk = (hasPath: boolean): string =>
  `Tighten this review: rewrite each item that review validate warns about, leaving its files as they are. ${hasPath ? "Keep the reading order, and place any item it leaves out." : "Then write the reading order."} Change no code.`;
/** What the offer to tighten a review says under its heading, by what is wrong with it. */
const TIGHTEN_WHY = {
  both: "Some items run past the length limits or use words the review bans, and nothing says what order to read them in. A thread rewrites those items and writes the order.",
  words: "Some items run past the length limits or use words the review bans. A thread rewrites them.",
  order: "Nothing says what order to read its items in. A thread writes the order, and you read by it with In order in the sidebar.",
} as const;
const TIGHTEN_KEEPS = "It changes no code, and an item whose files stay the same keeps your approval.";
const TIGHTEN_WAIT = "The thread that writes this review is still open, and it writes the reading order last. If it is still at work, let it finish first.";

const KEYS: readonly (readonly [string, string])[] = [
  ["A", "Approve the item and go to the next you haven't reviewed"],
  ["J  K", "Next and previous item"],
  ["N", "Next item you haven't reviewed"],
  ["C", "Comment on the words you selected, or put the caret in the Comments box"],
  ["Ctrl+Enter", "Request the change, or start the thread about the whole review"],
  ["B", "Flip a screenshot between before and after"],
  ["[  ]", "Step through the item's screenshots or files in the panel"],
  ["Esc", "Close the panel"],
];

function Stat({ value, of, label, tone }: { value: number; of?: number; label: string; tone?: string }) {
  return (
    <div className="grid gap-0.5" data-stat={label}>
      <span className={cn("text-lg font-semibold tabular-nums", tone)}>
        {value.toLocaleString("en-GB")}
        {of !== undefined && <span className="font-normal text-fg-muted"> / {of.toLocaleString("en-GB")}</span>}
      </span>
      <span className="text-xs text-fg-muted">{label}</span>
    </div>
  );
}

/** What a thread about the review as a whole is for. */
const PURPOSE: Record<ThreadPurpose, string> = { generate: "To write the review", cover: "To cover new files", tighten: "To tighten the review", general: "About the whole review", rounds: "To make the changes you asked for" };

/**
 * One review at a glance: how far it has got, which threads are open, what nothing covers yet, and its chapters.
 * It is also where a thread about the review as a whole starts, and where the user settles it. A settled review says so in
 * place of everything git would tell, and offers the two ways on: Bring back and Delete.
 */
export function Overview({
  review,
  act,
  viewer,
  onViewer,
  onItem,
  onNext,
  onUncovered,
  mode,
  onMode,
  onSettle,
  onDelete,
}: {
  review: ReviewView;
  act: Act;
  viewer: ViewerState | null;
  onViewer: (state: ViewerState | null) => void;
  onItem: (item: ItemId) => void;
  /** Goes to the next item to review, or null when none is left. */
  onNext: (() => void) | null;
  /** Shows the files nothing covers, in the sidebar's tree. */
  onUncovered: () => void;
  mode: ThreadMode;
  onMode: (mode: ThreadMode) => void;
  /** Asks first. */
  onSettle: () => void;
  /** Asks first. */
  onDelete: () => void;
}) {
  const { base, tip } = review.review;
  const settled = review.review.settledAt !== null;
  const t = review.tally;
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const open = review.threads.filter((th) => isOpen(th.phase.kind));
  /** The review's own threads that are no longer open. An item's are on the item's page. */
  const past = review.threads.filter((th) => th.scope.kind === "review" && !isOpen(th.phase.kind));
  const uncovered = review.files.filter((f) => f.items.length === 0);
  const covered = review.files.filter((f) => f.items.length > 0);
  const filesDone = covered.filter((f) => f.items.every((id) => review.items.find((i) => i.id === id)?.approval.state === "approved")).length;
  /** Whether a thread with this purpose was started and is still open. Whether its agent is still at work, only T3 knows. */
  const startedFor = (purpose: ThreadPurpose) => open.some((th) => th.phase.kind !== "start_failed" && th.scope.kind === "review" && th.scope.purpose === purpose);
  const writerStarted = review.items.length === 0 && startedFor("generate");
  const coverStarted = startedFor("cover");
  /** What a thread to tighten the review would have to do, or null when it has nothing to do or the review can't take one. */
  const toTighten = settled || review.items.length === 0 ? null : tighteningNeeded(review.needsTightening, review.path !== null);
  const titles = new Map(review.items.map((i) => [i.id, plainProse(i.title)]));
  const openBranch: OpenBranchDiff = (path, thread) =>
    onViewer(viewer?.kind === "diff" && viewer.thread === thread && viewer.path === path ? null : { kind: "diff", path, thread, item: null });
  const start = async (purpose: ThreadPurpose, message: string) => {
    setBusy(true);
    const started = await act({ kind: "start_thread", scope: { kind: "review", purpose }, message, mode });
    setBusy(false);
    return started;
  };
  const line = (th: ThreadView) => {
    const { scope } = th;
    return (
      <ThreadLine
        key={th.n}
        thread={th}
        tip={tip}
        act={act}
        onDiff={openBranch}
        viewing={viewer?.kind === "diff" && viewer.thread === th.n ? viewer.path : null}
        titled={scope.kind === "review"}
        settled={settled}
        lead={
          scope.kind === "review" ? (
            <p className="text-sm font-medium" data-thread-purpose={scope.purpose}>
              {PURPOSE[scope.purpose]}
            </p>
          ) : (
            <button
              type="button"
              onClick={() => onItem(scope.item)}
              className="justify-self-start rounded-sm text-left text-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              data-thread-item={scope.item}
            >
              {titles.get(scope.item) ?? th.title}
            </button>
          )
        }
      />
    );
  };

  return (
    <div className="grid min-w-0 gap-4" data-overview>
      <header className="flex min-w-0 items-start gap-4">
        <div className="min-w-0 flex-1">
          <PageHeader
            heading={review.review.title}
            description={
              <span className="min-w-0 wrap-anywhere">
                Everything on <span className="font-mono text-xs">{tip}</span> that is not yet on <span className="font-mono text-xs">{base}</span>, in {review.project.name}
              </span>
            }
          />
        </div>
        <span className="flex shrink-0 items-center gap-1">
          {!settled && (
            <Button variant="ghost" size="xs" onClick={onSettle} data-settle-review>
              <CircleCheck aria-hidden />
              Settle
            </Button>
          )}
          <EditReview review={review} act={act} open={editing} onOpenChange={setEditing} />
        </span>
      </header>

      {settled && (
        <Callout
          tone="info"
          heading="This review is settled"
          actions={
            <>
              <Button onClick={() => void act({ kind: "settle", settled: false })} data-bring-back-review>
                Bring back
              </Button>
              <Button variant="ghost" onClick={onDelete} data-delete-settled>
                Delete
              </Button>
            </>
          }
          data-banner="settled"
        >
          <p>Its diffs are not read while it is settled, so line counts, the file map and each branch's state are missing. Your approvals and the items' words are as you left them.</p>
          <p>Bring it back to review it again. Its threads stay closed.</p>
        </Callout>
      )}

      {!settled && review.git.kind === "unavailable" && (
        <Callout
          tone="danger"
          heading="Git can't read this review's branches"
          actions={
            <>
              <Button onClick={() => void act({ kind: "check" })} data-check-git>
                Check again
              </Button>
              <Button variant="ghost" onClick={() => setEditing(true)} data-change-refs>
                Change the branches
              </Button>
            </>
          }
          data-banner="git"
        >
          <p className="wrap-anywhere">{review.git.reason}</p>
          <p>Approvals and the items' words are kept. Line counts, diffs and the file map come back once git answers.</p>
        </Callout>
      )}

      {review.items.length === 0 ? (
        <Empty className="rounded-lg bg-card ring-1 ring-border" data-review-empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FileSearch aria-hidden />
            </EmptyMedia>
            <EmptyTitle>This review has no items yet</EmptyTitle>
            {settled ? (
              <EmptyDescription>It was settled before an agent wrote any. Bring it back to start a thread that writes them.</EmptyDescription>
            ) : (
              <EmptyDescription>
                An agent writes them from the diff. Start a thread here, or run <Code>/use-review</Code> in a T3 thread on {review.project.name}.
              </EmptyDescription>
            )}
          </EmptyHeader>
          {!settled && (
            <EmptyContent>
              <Button variant="accent" disabled={busy} onClick={() => void start("generate", GENERATE)} data-start-generate>
                Start a thread to write it
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : (
        <section className="grid min-w-0 gap-4 rounded-lg bg-card p-4 shadow-xs ring-1 ring-border" data-section="progress">
          <div className="flex flex-wrap gap-x-10 gap-y-3">
            <Stat value={t.approved} of={t.total} label="items approved" tone={t.approved === t.total ? "text-success" : undefined} />
            <Stat value={t.inThread} label="in a thread" />
            <Stat value={t.stale} label="changed since you approved" tone={t.stale > 0 ? "text-warning" : undefined} />
            <Stat value={t.none} label="not reviewed" />
            {review.git.kind === "ok" && <Stat value={filesDone} of={covered.length} label="files with every item approved" />}
          </div>
          <Meter tally={t} className="h-2" />
          {!settled && (
            <div className="flex flex-wrap items-center gap-2">
              {onNext === null ? (
                <span className="text-sm text-fg-muted">Every item is approved or in a thread.</span>
              ) : (
                <Button variant="accent" onClick={onNext} data-continue>
                  {t.approved + t.stale + t.inThread > 0 ? "Continue reviewing" : "Start reviewing"}
                  <ArrowRight data-icon="inline-end" aria-hidden />
                </Button>
              )}
            </div>
          )}
        </section>
      )}

      {(open.length > 0 || past.length > 0) && (
        <Section
          heading={writerStarted ? "A thread was started to write this review" : "Threads"}
          aside={<Count>{open.length === 0 ? "none open" : `${open.length} open`}</Count>}
          note={writerStarted ? "Chapters and items appear here, and in the sidebar, as it commits them." : undefined}
          data-section="threads"
        >
          {open.length > 0 && <ul className="grid min-w-0">{open.map(line)}</ul>}
          {past.length > 0 && <ClosedThreads count={past.length}>{past.map(line)}</ClosedThreads>}
        </Section>
      )}

      {uncovered.length > 0 && review.items.length > 0 && (
        <Callout
          tone="warning"
          heading={`${uncovered.length} changed file${uncovered.length === 1 ? " isn't" : "s aren't"} covered by any item`}
          actions={
            <>
              <Button disabled={busy} onClick={() => void start("cover", COVER)} data-start-cover>
                Start a thread to cover them
              </Button>
              <Button variant="ghost" onClick={onUncovered} data-show-uncovered>
                Show them
              </Button>
            </>
          }
          data-banner="uncovered"
        >
          <p>They changed on {tip} after the review was written, or were left out of it. Nothing here describes them yet.</p>
          {coverStarted && <p data-cover-started>A thread was started to cover them.</p>}
        </Callout>
      )}

      {toTighten !== null && (
        <Callout
          tone="info"
          heading={toTighten}
          actions={
            <Button disabled={busy} onClick={() => void start("tighten", tightenAsk(review.path !== null))} data-start-tighten>
              Start a thread to tighten it
            </Button>
          }
          data-banner="tighten"
        >
          <p>{TIGHTEN_WHY[review.needsTightening > 0 ? (review.path === null ? "both" : "words") : "order"]}</p>
          <p>{TIGHTEN_KEEPS}</p>
          {startedFor("generate") && <p data-tighten-wait>{TIGHTEN_WAIT}</p>}
          {startedFor("tighten") && <p data-tighten-started>A thread was started to tighten it.</p>}
        </Callout>
      )}

      {review.chapters.length > 0 && (
        <section className="grid min-w-0 gap-3" aria-label="Chapters" data-section="chapters">
          <h2 className="text-base font-semibold">Chapters</h2>
          <ul className="grid-cards grid gap-3">
            {review.chapters.map((c) => {
              const items = review.items.filter((i) => i.chapter === c.n);
              const ct = tallyOf(items);
              const first = items.find((i) => i.approval.state !== "approved" && i.threads.length === 0) ?? items[0];
              const body = (
                <>
                  <span className="text-xs text-fg-muted">
                    Chapter {c.n}
                    {c.ready ? "" : " · to come"}
                  </span>
                  <span className="text-base font-semibold">{plainProse(c.title)}</span>
                  <span className="text-sm text-fg-muted">
                    <Prose text={c.blurb} />
                  </span>
                  {c.ready && (
                    <span className="mt-auto grid gap-1.5 pt-2">
                      <Meter tally={ct} />
                      <span className="text-xs text-fg-muted tabular-nums" data-chapter-count>
                        {ct.approved} of {ct.total} approved
                        {ct.inThread > 0 ? ` · ${ct.inThread} in a thread` : ""}
                        {ct.stale > 0 ? ` · ${ct.stale} changed` : ""}
                        {/* The count comes from the diff, so a review git wasn't read for, a settled one included, has none to give. */}
                        {review.git.kind === "ok" ? ` · ${c.files} file${c.files === 1 ? "" : "s"}` : ""}
                      </span>
                    </span>
                  )}
                </>
              );
              return (
                <li key={c.n} className="grid min-w-0" data-chapter-card={c.n} data-ready={c.ready}>
                  {c.ready && first !== undefined ? (
                    <button
                      type="button"
                      onClick={() => onItem(first.id)}
                      className="flex min-w-0 flex-col gap-1 rounded-lg bg-card p-4 text-left shadow-xs ring-1 ring-border outline-none hover:shadow-sm hover:ring-border-strong focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-muted"
                    >
                      {body}
                    </button>
                  ) : (
                    <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-dashed border-border-strong p-4">{body}</div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {review.items.length > 0 && (
        <Section heading="Start a thread about the whole review" note="For something no single item holds: a question across chapters, or a change to how the review is cut." data-section="review-composer">
          <Composer
            value={text}
            onChange={setText}
            placeholder="What should the agent do, or tell you?"
            mode={mode}
            onMode={onMode}
            tip={tip}
            tipCheckout={review.tipCheckout}
            busy={busy}
            onSend={() => void start("general", text.trim()).then((started) => started && setText(""))}
            settled={settled}
          />
        </Section>
      )}

      <Section heading="Keys" data-section="keys">
        <dl className="grid-keys grid items-baseline gap-x-4 gap-y-1.5 text-sm">
          {KEYS.map(([keys, does]) => (
            <Fragment key={keys}>
              <dt className="flex justify-end">
                <Kbd>{keys}</Kbd>
              </dt>
              <dd className="min-w-0 text-fg-muted">{does}</dd>
            </Fragment>
          ))}
        </dl>
      </Section>
    </div>
  );
}
