import { ArrowRight, FileSearch } from "lucide-react";
import { Fragment, useState } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Count } from "@/components/ui/count";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Code, Kbd } from "@/components/ui/kbd";
import { PageHeader } from "@/components/ui/page-header";
import { tally as tallyOf } from "../core/machines";
import type { ItemId, ReviewView, ThreadMode, ThreadView } from "../core/types";
import { Composer } from "./Composer";
import { EditReview } from "./EditReview";
import { Meter } from "./Meter";
import { Section } from "./page";
import { ThreadCard, ThreadRow, threadItem, type Act, type OpenBranchDiff } from "./Threads";
import type { ViewerState } from "./Viewer";

const COVER = "Write items for the changed files that no item covers yet, in the chapters they belong to.";
const GENERATE = "Write this review: read the diff, plan its chapters, and write an item for each behaviour or decision.";

const KEYS: readonly (readonly [string, string])[] = [
  ["A", "Approve the item and go to the next you haven't reviewed"],
  ["J  K", "Next and previous item"],
  ["N", "Next item you haven't reviewed"],
  ["T", "Put the caret in the thread composer"],
  ["Ctrl+Enter", "Start the thread, or send a follow-up"],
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

const reviewThreadTitle = (t: ThreadView): string =>
  t.scope.kind === "item" ? t.title : t.scope.purpose === "generate" ? "Writing the review" : t.scope.purpose === "cover" ? "Covering new files" : "About the whole review";

/**
 * One review at a glance: how far it has got, what its threads are doing, what nothing covers yet, and its chapters.
 * It is also where a thread about the review as a whole starts.
 */
export function Overview({
  review,
  now,
  act,
  viewer,
  onViewer,
  onItem,
  onNext,
  onUncovered,
  mode,
  onMode,
}: {
  review: ReviewView;
  now: number;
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
}) {
  const { base, tip } = review.review;
  const t = review.tally;
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const open = review.threads.filter((th) => th.open);
  const whole = open.filter((th) => th.scope.kind === "review");
  const onItems = open.filter((th) => th.scope.kind === "item");
  const uncovered = review.files.filter((f) => f.items.length === 0);
  const covered = review.files.filter((f) => f.items.length > 0);
  const filesDone = covered.filter((f) => f.items.every((id) => review.items.find((i) => i.id === id)?.approval.state === "approved")).length;
  const writing = whole.some((th) => th.scope.kind === "review" && th.scope.purpose === "generate");
  const covering = whole.some((th) => th.scope.kind === "review" && th.scope.purpose === "cover");
  const titles = new Map(review.items.map((i) => [i.id, i.title]));
  const openBranch: OpenBranchDiff = (path, thread) =>
    onViewer(viewer?.kind === "diff" && viewer.thread === thread && viewer.path === path ? null : { kind: "diff", path, thread, item: null });
  const start = async (purpose: "generate" | "cover" | "general", message: string) => {
    setBusy(true);
    const started = await act({ kind: "start_thread", scope: { kind: "review", purpose }, message, mode });
    setBusy(false);
    return started;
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
        <EditReview review={review} act={act} open={editing} onOpenChange={setEditing} />
      </header>

      {review.git.kind === "unavailable" && (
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
        writing ? (
          <Section heading="The agent is writing this review" note="Chapters and items appear here, and in the sidebar, as it commits them." data-section="writing">
            {whole.map((th) => (
              <ThreadCard key={th.n} thread={th} tip={tip} now={now} act={act} onDiff={openBranch} viewing={viewer?.kind === "diff" && viewer.thread === th.n ? viewer.path : null} />
            ))}
          </Section>
        ) : (
          <Empty className="rounded-lg bg-card ring-1 ring-border" data-review-empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <FileSearch aria-hidden />
              </EmptyMedia>
              <EmptyTitle>This review has no items yet</EmptyTitle>
              <EmptyDescription>
                An agent writes them from the diff. Start a thread here, or run <Code>/use-review</Code> in a T3 thread on {review.project.name}.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button variant="accent" disabled={busy} onClick={() => void start("generate", GENERATE)} data-start-generate>
                Start a thread to write it
              </Button>
            </EmptyContent>
          </Empty>
        )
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
        </section>
      )}

      {review.items.length > 0 && whole.length > 0 && (
        <Section heading="About the whole review" aside={<Count>{`${whole.length} open`}</Count>} data-section="review-threads">
          {whole.map((th) => (
            <ThreadCard
              key={th.n}
              thread={th}
              tip={tip}
              now={now}
              act={act}
              onDiff={openBranch}
              viewing={viewer?.kind === "diff" && viewer.thread === th.n ? viewer.path : null}
              lead={<p className="text-sm font-medium">{reviewThreadTitle(th)}</p>}
            />
          ))}
        </Section>
      )}

      {onItems.length > 0 && (
        <Section heading="Threads on items" aside={<Count>{`${onItems.length} open`}</Count>} note="Each one is live. Select an item to see its thread in full." id="threads" data-section="item-threads">
          <ul className="grid min-w-0">
            {onItems.map((th) => {
              const item = threadItem(th);
              return <ThreadRow key={th.n} thread={th} now={now} title={item === null ? th.title : (titles.get(item) ?? th.title)} onOpen={item === null ? null : () => onItem(item)} />;
            })}
          </ul>
        </Section>
      )}

      {uncovered.length > 0 && review.items.length > 0 && (
        <Callout
          tone="warning"
          heading={`${uncovered.length} changed file${uncovered.length === 1 ? " isn't" : "s aren't"} covered by any item`}
          actions={
            <>
              <Button disabled={busy || covering} onClick={() => void start("cover", COVER)} data-start-cover>
                {covering ? "A thread is covering them" : "Start a thread to cover them"}
              </Button>
              <Button variant="ghost" onClick={onUncovered} data-show-uncovered>
                Show them
              </Button>
            </>
          }
          data-banner="uncovered"
        >
          <p>They changed on {tip} after the review was written, or were left out of it. Nothing here describes them yet.</p>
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
                  <span className="text-base font-semibold">{c.title}</span>
                  <span className="text-sm text-fg-muted">{c.blurb}</span>
                  {c.ready && (
                    <span className="mt-auto grid gap-1.5 pt-2">
                      <Meter tally={ct} />
                      <span className="text-xs text-fg-muted tabular-nums">
                        {ct.approved} of {ct.total} approved
                        {ct.inThread > 0 ? ` · ${ct.inThread} in a thread` : ""}
                        {ct.stale > 0 ? ` · ${ct.stale} changed` : ""} · {c.files} file{c.files === 1 ? "" : "s"}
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
