import { Activity, Archive, ArrowRight, Check, CircleCheck, Copy, FileSearch, TriangleAlert } from "lucide-react";
import { Fragment, type ReactNode, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn } from "cn";
import { backShortcut, confirmShortcut, importShortcut, noteShortcut } from "./navigation/keys";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Count } from "@/components/ui/count";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Code, Kbd } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/spinner";
import { Hint } from "@/components/ui/tooltip";
import { PageHeader } from "@/components/ui/page-header";
import { isOpen, tally as tallyOf, unreviewed } from "../core/machines";
import type { ChainN, ItemId, ReviewView, ThreadPurpose, ThreadView, UserAction } from "../core/types";
import { plainProse, prStanding } from "../core/voice";
import type { Api } from "./api";
import { noPrDescription, tightenOffer } from "./chainPage";
import { ReviewComments } from "./Chains";
import { chainCounts, stateCounts, type ChainFilter } from "./commentsPage";
import { EditReview } from "./EditReview";
import { ReviewIndex } from "./document/References";
import { fileHasGaps } from "./tree";
import { guideCautions } from "./navigation/progress";
import { privateLabel } from "./navigation/copy";
import { Markdown } from "./Markdown";
import { useBusy, useSay } from "./hooks";
import { Meter, tallyCounts } from "./Meter";
import { ChainStateIcon } from "./status";
import type { Notice } from "./notice";
import { Prose, Section } from "./page";
import { Explainers, GuideIntro, Revision } from "./planning/Guide";
import { ProviderIcon } from "./planning/ProviderIcon";
import { displayModel, effortLabel } from "./planning/modelCatalog";
import { activityWaiting } from "./progress/model";
import { pendingNow, runProgress } from "./progress/session";
import { providerName } from "./progress/labels";
import type { ReviewMemory } from "./navigation/storage";
import { ReadingContext } from "./readingState";
import { ActivityButton } from "./SessionActivity";
import { ClosedThreads, ThreadLine, type Act, type OpenBranchDiff } from "./Threads";
import { sourceLink } from "./sourceLink";
import type { ViewerState } from "./Viewer";
import { copyText } from "./panes/windows";


const KEYS: readonly (readonly [string, string])[] = [
  ["A", "Approve the item and go to the next you haven't reviewed"],
  ["J  K", "Next and previous item"],
  ["N", "Next item you haven't reviewed"],
  ["Q", "Go to the item's questions, and Back in the item bar returns you"],
  ["Alt+←", "Back to the page you were on"],
  ["C", "Comment on the words you selected, or put the caret in the Comments box"],
  ["Ctrl+Enter", "Request the change in a comment, or send your words to a dive"],
  ["Alt+Enter", "Ask in a comment"],
  ["B", "Flip a screenshot between before and after"],
  ["[  ]", "Step through the item's screenshots or files in the panel"],
  ["Esc", "Close the panel"],
];

const PRIVATE_KEYS: typeof KEYS = [
  ...KEYS.slice(0, 4),
  [backShortcut, "Back in the active pane"],
  ["C", "Comment on a selection or on the item"],
  ["D", "Cite the selection in Chat"],
  [noteShortcut, "Save a private note about your selection"],
  [importShortcut, "Follow an import from the code pane"],
  [confirmShortcut, "Submit your question or add a change to the pending batch"],
  ["Enter", "Send a chat message or save a citation"],
  ...KEYS.slice(8),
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

/**
 * How many of the review's chains are in each state. A count opens the Comments page with only that state's chains
 * showing, and a count of none is no link.
 */
function CommentCounts({ review, onComments }: { review: ReviewView; onComments: (filter: ChainFilter) => void }) {
  const counts = stateCounts(review);
  return (
    <div role="group" aria-label={review.privateRuntime ? "Conversations by state" : "Comments by state"} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm" data-comment-counts>
      <span className="text-xs text-fg-muted">{review.privateRuntime ? "Messages" : "Comments"}</span>
      {counts.filter(({ count }) => !review.privateRuntime || count > 0).map(({ state, count, label }) =>
        count === 0 ? (
          <span key={state} className="flex items-center gap-1.5 text-fg-muted tabular-nums" data-comment-count={state}>
            <ChainStateIcon state={state} />
            {label}
          </span>
        ) : (
          <button
            key={state}
            type="button"
            onClick={() => onComments(state)}
            className="flex items-center gap-1.5 rounded-sm tabular-nums outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            data-comment-count={state}
            data-comment-count-link
          >
            <ChainStateIcon state={state} />
            {review.privateRuntime ? count + " " + {
              open: "open", working: "in progress", waiting: count === 1 ? "reply ready" : "replies ready", approved: "resolved",
            }[state] : label}
          </button>
        ),
      )}
    </div>
  );
}

/** How long a copy button reads "Copied". */
const COPIED_MS = 2000;

/** Each part of the PR description a button copies, with the button's words, what a screen reader is told, and what a failure says. */
const PR_PARTS = {
  title: { copy: "Copy title", copied: "Copied the title", said: "Copied the PR title.", failed: "Couldn't copy the PR title" },
  body: { copy: "Copy description", copied: "Copied the description", said: "Copied the PR description.", failed: "Couldn't copy the PR description" },
} as const;
type PrPart = keyof typeof PR_PARTS;

/**
 * The overview's last section: the PR description the author wrote, for the user to paste into a pull request. Each
 * button puts its part on the clipboard as the author wrote it, the body as Markdown, and reads "Copied" for a moment.
 * Only the button last pressed reads so, and a press again starts its moment over. With no description it says so.
 */
function PrDescriptionSection({ review, say, showNotice }: { review: ReviewView; say: (text: string) => void; showNotice: (notice: Notice) => void }) {
  const { pr } = review;
  const [copied, setCopied] = useState<{ readonly part: PrPart } | null>(null);
  useEffect(() => {
    if (copied === null) return;
    const timer = setTimeout(() => setCopied(null), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = (part: PrPart, text: string) =>
    void copyText(text).then(
      () => {
        setCopied({ part });
        say(PR_PARTS[part].said);
      },
      (e: unknown) => {
        setCopied(null);
        showNotice({ title: PR_PARTS[part].failed, detail: e instanceof Error ? e.message : String(e) });
      },
    );
  const button = (part: PrPart, text: string) => {
    const done = copied?.part === part;
    return (
      <Button variant="ghost" size="xs" className="shrink-0" onClick={() => copy(part, text)} aria-label={done ? PR_PARTS[part].copied : undefined} data-pr-copy={part} data-copied={done || undefined}>
        {done ? <Check aria-hidden /> : <Copy aria-hidden />}
        {done ? "Copied" : PR_PARTS[part].copy}
      </Button>
    );
  };
  return (
    <Section heading="PR description" note={pr === null ? undefined : "A title and a short body for the pull request, as the author wrote them."} data-section="pr">
      {pr === null ? (
        <p className="text-base text-fg-muted" data-pr-none>
          {noPrDescription(review.review.settledAt !== null, review.items.length)}
        </p>
      ) : (
        <>
          <div className="flex min-w-0 items-start gap-3">
            <p className="min-w-0 flex-1 text-base font-semibold wrap-anywhere" data-pr-title>
              {pr.title}
            </p>
            {button("title", pr.title)}
          </div>
          <Markdown source={pr.body} className="max-w-sheet text-base/relaxed" />
          <div>{button("body", pr.body)}</div>
        </>
      )}
    </Section>
  );
}

/** What a thread about the review as a whole is for. */
const PURPOSE: Record<ThreadPurpose, string> = { generate: "To write the review", cover: "To cover new files", tighten: "To tighten the review", general: "About the whole review", rounds: "To make the changes you asked for" };

/**
 * One review at a glance: how far it has got, which threads are open, what nothing covers yet, and its chapters. It is
 * also where the user comments on the review as a whole, asks the author to tighten it, and settles it. A settled
 * review says so in place of everything git would tell, and offers the two ways on: Bring back and Delete.
 */
export function Overview({
  api,
  review,
  act,
  tell,
  refresh,
  showNotice,
  viewer,
  onViewer,
  onItem,
  onNext,
  onUncovered,
  chainAsked,
  onChainAsked,
  onChain,
  onComments,
  onSettle,
  onDelete,
  onActivity,
  onChangeAgent,
  onFinish,
  memory,
  chatControls,
}: {
  onActivity?: () => void;
  onChangeAgent?: () => void;
  onFinish?: () => void;
  memory?: ReviewMemory;
  chatControls?: ReactNode;
  api: Api;
  review: ReviewView;
  act: Act;
  /** Sends an action and answers why the server refused it, or null, with no notice. */
  tell: (action: UserAction) => Promise<string | null>;
  /** Reads the review again. */
  refresh: () => void;
  showNotice: (notice: Notice) => void;
  viewer: ViewerState | null;
  onViewer: (state: ViewerState | null) => void;
  onItem: (item: ItemId) => void;
  /** Goes to the next item to review, or null when none is left. */
  onNext: (() => void) | null;
  /** Shows the files nothing covers, in the sidebar's tree. */
  onUncovered: () => void;
  /** A chain about the whole review asked to open, until the overview's Comments meets the ask or drops it with `onChainAsked`. */
  chainAsked: ChainN | null;
  onChainAsked: () => void;
  /** Asks for a chain about the whole review to open, as a notice's Show does. */
  onChain: (n: ChainN) => void;
  /** Opens the Comments page with `filter`. */
  onComments: (filter: ChainFilter) => void;
  /** Asks first. */
  onSettle: () => void;
  /** Asks first. */
  onDelete: () => void;
}) {
  const { base, tip } = review.review;
  const settled = review.review.settledAt !== null;
  const t = review.tally;
  const reading = useContext(ReadingContext);
  const guided = !!review.guide || !!review.privateRuntime;
  const cautions = guideCautions(review.items, review.guide?.attentionItems);
  const writer = review.sessions?.find((session) => session.role === "writer");
  const needsInput = writer && pendingNow(writer) > 0;
  const attention = review.privateRuntime && !settled ? activityWaiting(review) : 0;
  const writing = writer && ["starting", "running", "preparing"].includes(writer.status);
  // The defaults for new sessions may have changed since this writer started.
  const agent = writer?.agent;
  const model = agent && displayModel(agent.model);
  const fileCount = review.files.filter((f) => f.coverage?.approved).length;
  const gaps = review.files.filter(fileHasGaps);
  const recovery = review.agentSetup?.retry;
  const failedStarts = review.threads.filter(th => th.phase.kind === "start_failed" && th.n !== recovery?.thread);
  const failedWriter = failedStarts.some(th => th.scope.kind === "review" && th.scope.purpose === "generate");
  const changeAgent = review.privateRuntime && !settled && onChangeAgent &&
    <Button variant={recovery ? "accent" : "outline"} onClick={onChangeAgent} data-change-agent>
      {recovery ? "Review settings and retry" : "Change provider or model"}
    </Button>;
  const writerError = !!writer?.error || ["failed", "error", "interrupted", "cancelled", "unreachable", "unknown"].includes(writer?.status ?? "");
  const unread = (id: ItemId) => !reading?.ready || !reading.read.has(id);
  const path = review.path?.groups.find((group) => group.items.some(unread));
  const first = path?.items.find(unread);
  const startedReading = reading?.ready && review.items.some(item => reading.read.has(item.id));
  const [editing, setEditing] = useState(false);
  const [tightening, runTighten] = useBusy();
  const [say, live] = useSay("data-overview-live");
  const tightenBanner = useRef<HTMLDivElement>(null);
  /** Tighten goes once the author has the round, so the banner takes the focus the button had. */
  const keepTighten = useRef(false);
  useLayoutEffect(() => {
    if (!keepTighten.current) return;
    keepTighten.current = false;
    tightenBanner.current?.focus();
  });
  const open = review.threads.filter((th) => isOpen(th.phase.kind));
  /** The review's own threads that are no longer open. An item's are on the item's page. */
  const past = review.threads.filter((th) => th.scope.kind === "review" && !isOpen(th.phase.kind));
  const uncovered = review.files.filter((f) => f.items.length === 0);
  const covered = review.files.filter((f) => f.items.length > 0);
  const filesDone = covered.filter((f) => f.items.every((id) => review.items.find((i) => i.id === id)?.approval.state === "approved")).length;
  /** Whether a thread with this purpose was started and is still open. Whether its agent is still at work, only T3 knows. */
  const startedFor = (purpose: ThreadPurpose) => open.some((th) => th.phase.kind !== "start_failed" && th.scope.kind === "review" && th.scope.purpose === purpose);
  const writerStarted = review.items.length === 0 && startedFor("generate");
  const waiting = !settled && !recovery && !failedWriter && !writerError && !needsInput && writer?.last?.state !== "finished" &&
    (writing || (!writer && writerStarted) || writer?.last?.state === "unconfirmed");
  const progress = waiting && writer?.last?.state === "working" ? runProgress(writer.last, writer.controls) : undefined;
  const writerStatus = progress?.heading ?? "Writer status unconfirmed";
  const providerOnly = writer?.last?.activity === "unsupported" || writer?.last?.activity === "limited";
  const checkWriter = progress?.interrupted ? "Check Activity for the outcome before retrying." :
    providerOnly ? "Check the provider before retrying. The writer may still be running." :
    "Open Activity to check the writer’s status before retrying.";
  const writerLine = agent && !settled && (waiting || needsInput) && (
    <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-fg-muted wrap-anywhere" data-writing-agent>
      <span className="inline-flex items-center gap-1.5 font-medium text-fg">
        <ProviderIcon provider={agent.provider} />{providerName(agent.provider)}
      </span>
      <Hint side="right" label={agent.model} disabled={model === agent.model}>
        <span tabIndex={model === agent.model ? undefined : 0}>{model} · {effortLabel(agent.effort).toLowerCase()} effort</span>
      </Hint>
      <span aria-hidden>·</span>
      <span className={agent.access === "write" ? "text-warning" : undefined}>
        {agent.access === "ask" ? "Ask first" : agent.access === "read-only" ? "Read-only" :
          agent.access === "write" ? "Full access" : "Project default access"}
      </span>
    </p>
  );
  const empty = review.items.length === 0;
  const activity = review.privateRuntime && onActivity && (
    <Button size={attention || empty ? "default" : "xs"} variant={attention || (empty && needsInput) ? "accent" : empty ? "outline" : "ghost"} onClick={onActivity} data-writer-activity>
      <Activity aria-hidden />
      {attention ? `Activity · ${attention} ${attention === 1 ? "needs" : "need"} attention` :
        empty ? "Open Activity" : progress?.short ?? "Activity"}
    </Button>
  );
  const firstFile = review.git.kind === "ok" ? review.files[0]?.path : undefined;
  const tighten = tightenOffer({ settled, items: review.items.length, needsTightening: review.needsTightening, hasPath: review.path !== null, pr: prStanding(review.pr), round: review.tighten, writerOpen: startedFor("generate") });
  const sendTighten = () =>
    void runTighten(async () => {
      if (!(await act({ kind: "send_tighten" }))) return;
      say("A request to tighten the review was sent to the author.");
      keepTighten.current = true;
    });
  const titles = new Map(review.items.map((i) => [i.id, plainProse(i.title)]));
  const approved = t.approved === t.total;
  const finish = review.privateRuntime && approved && onFinish;
  const stale = review.items.find(item => item.approval.state === "stale");
  const messages = chainCounts(review);
  const discussion = messages.waiting ? "waiting" : messages.working ? "working" : messages.open ? "open" : null;
  const outstanding = review.items.find(item => item.approval.state !== "approved");
  const suggested = guided && !approved && !stale && (onNext || !discussion) && path && first && titles.has(first)
    ? { id: first, why: path.why, title: titles.get(first) } : null;
  const nextVariant = attention ? "outline" : "accent";
  const openBranch: OpenBranchDiff = (path, thread) =>
    onViewer(viewer?.kind === "diff" && viewer.thread === thread && viewer.path === path ? null : { kind: "diff", path, thread, item: null });
  const line = (th: ThreadView) => {
    const { scope } = th;
    return (
      <ThreadLine
        key={th.n}
        thread={th}
        activity={th.hasActivity && <ActivityButton key={th.thread} api={api} review={review.review.id} thread={th} />}
        tip={tip}
        act={act}
        onDiff={openBranch}
        viewing={viewer?.kind === "diff" && viewer.thread === th.n ? viewer.path : null}
        titled={!review.privateRuntime && scope.kind === "review"}
        settled={settled}
        lead={
          scope.kind === "review" ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-medium" data-thread-purpose={scope.purpose}>
                {review.privateRuntime && scope.purpose === "generate" ? "Review writer" : PURPOSE[scope.purpose]}
              </p>
              {scope.purpose === "generate" && th.phase.kind === "start_failed" && changeAgent}
            </div>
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
    <div className="grid min-w-0 gap-5" data-overview data-guided={guided || undefined}>
      <header className="flex min-w-0 items-start gap-4">
        <div className="min-w-0 flex-1">
          <PageHeader
            heading={<span className="wrap-anywhere">{review.review.title}</span>}
            description={
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 wrap-anywhere">
                <span>{review.project.name} · <span className="font-mono text-xs">{tip}</span> into <span className="font-mono text-xs">{base}</span></span>
                <Revision review={review} />
                {review.ownership && <span>{review.ownership === "peer" ? "Peer review" : "My changes"}</span>}
              </span>
            }
          />
        </div>
        <span className="flex shrink-0 items-center gap-1">
          {!settled && (
            <Button variant="ghost" size="xs" onClick={onSettle} data-settle-review>
              {review.privateRuntime ? <><Archive aria-hidden />Archive</> : <><CircleCheck aria-hidden />Settle</>}
            </Button>
          )}
          <EditReview review={review} act={act} open={editing} onOpenChange={setEditing} />
        </span>
      </header>

      {settled && (
        <Callout
          tone="info"
          heading={review.privateRuntime ? "Archived" : "This review is settled"}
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
          {review.privateRuntime ? <p>Your decisions and messages are saved. Bring the review back to compare code and continue.</p> : <>
            <p>Its diffs are not read while it is settled, so line counts, the file map and each branch's state are missing. Your approvals and the items' words are as you left them.</p>
            <p>Bring it back to review it again. Its threads stay closed.</p>
          </>}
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
          <p>Your approvals and the review are saved. Reconnect to Git to see the changed files and compare revisions.</p>
        </Callout>
      )}

      {review.privateRuntime && failedStarts.length > 0 && (
        <ul className="grid min-w-0">{failedStarts.map(line)}</ul>
      )}
      {review.privateRuntime && !settled && !recovery && !failedWriter && writerError && (
        <Callout tone="warning" heading={writer?.status === "unreachable" ? "Lost contact with the writer" : "Review generation needs attention"}
          actions={changeAgent} data-writer-error>
          {writer?.error && <p className="wrap-anywhere">{privateLabel(writer.error)}</p>}
        </Callout>
      )}
      <GuideIntro review={review} onItem={onItem} memory={memory} />
      <Explainers key={review.review.id} review={review} memory={memory} onItem={onItem}
        onFile={(path) => onViewer(sourceLink(path, null))} />
      {chatControls}

      {review.items.length === 0 ? (
        review.privateRuntime ? (
          <section className="grid min-w-0 gap-3 border-t border-border pt-4" data-review-empty>
            <div role="status" className="grid min-w-0 gap-1">
              <h2 className="flex items-center gap-2 text-base font-semibold">
                {progress?.active && <Spinner aria-hidden className="size-4 text-fg-muted" />}
                {settled ? "No items to show" :
                  recovery ? (recovery.blocked ? "The comparison changed" : "The writer couldn’t finish") :
                  needsInput ? "The writer needs your input" :
                  waiting ? writerStatus : "No items published"}
              </h2>
              {writerLine}
              <p className="max-w-measure text-sm/relaxed text-fg-muted wrap-anywhere">
                {settled ? "Bring the review back to continue." :
                  recovery ? privateLabel(recovery.blocked ?? review.agentSetup?.blocked ?? recovery.reason) :
                  needsInput ? (providerOnly ? "Check the provider for the request. You can’t respond here." :
                    "Open Activity to answer a question or review a permission request.") :
                  failedWriter ? "Check the error above, then retry." :
                  writer?.status === "unreachable" ? "Check the writer’s connection in Activity before trying again." :
                  progress?.active ? "Items appear here as the writer publishes them. You can come back later." :
                  waiting ? checkWriter :
                  writer ? "Check the writer’s last response in Activity." : "Activity shows whether the writer started."}
              </p>
            </div>
            {!settled && <div className="flex min-w-0 flex-wrap items-center gap-2">
              {recovery && !recovery.blocked && !review.agentSetup?.blocked && changeAgent}
              {activity}
              {waiting && firstFile && (
                <Button variant="ghost" onClick={() => onViewer(sourceLink(firstFile, null))} data-first-file>
                  <FileSearch aria-hidden />Inspect first changed file
                </Button>
              )}
              {writer && !waiting && !writing && !needsInput && !recovery && !failedWriter && !writerError && changeAgent}
            </div>}
          </section>
        ) : (
          <Empty className="rounded-lg bg-card ring-1 ring-border" data-review-empty>
            <EmptyHeader>
              <EmptyMedia variant="icon"><FileSearch aria-hidden /></EmptyMedia>
              <EmptyTitle>This review has no items yet</EmptyTitle>
              <EmptyDescription>
                {settled ? "It was settled before an agent wrote any. Bring it back to have an agent write them." :
                  review.agent ? <>Chapters and items appear as the writer finishes them. You can leave and come back.</> :
                  <>Start a writer from New review or run <Code>/use-review</Code> in T3 on {review.project.name}.</>}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )
      ) : (
        <section className={guided ? "grid min-w-0 gap-3 border-t border-border pt-4" : "grid min-w-0 gap-4 rounded-lg bg-card p-4 shadow-xs ring-1 ring-border"} data-section="progress">
          {!guided && (
            <>
              <div className="flex flex-wrap gap-x-10 gap-y-3">
                <Stat value={t.approved} of={t.total} label="items approved" tone={t.approved === t.total ? "text-success" : undefined} />
                <Stat value={t.inThread} label="in a thread" />
                <Stat value={t.commented} label="commented on" />
                <Stat value={t.stale} label="changed since you approved" tone={t.stale > 0 ? "text-warning" : undefined} />
                <Stat value={t.none} label="not reviewed" />
                {review.git.kind === "ok" && <Stat value={filesDone} of={covered.length} label="files with every item approved" />}
              </div>
              <Meter tally={t} className="h-2" />
              <CommentCounts review={review} onComments={onComments} />
            </>
          )}
          {!settled && attention > 0 && suggested && <div>{activity}</div>}
          {!settled && (suggested ? (
            <div className="grid min-w-0 gap-1.5 wrap-anywhere">
              <h2 className="text-sm font-semibold">{startedReading ? "Next in the reading order" : "Suggested starting point"}</h2>
              <p className="max-w-sheet text-base/relaxed"><Prose text={suggested.why} /></p>
              <Button variant={nextVariant} size="choice" className="w-fit min-w-0 max-w-full justify-self-start"
                onClick={() => onItem(suggested.id)} data-continue data-guide-start={suggested.id}>
                <span className="min-w-0 wrap-anywhere">{suggested.title}</span>
                <ArrowRight aria-hidden data-icon="inline-end" />
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {attention > 0 && activity}
              {finish ? (
                <Button variant={nextVariant} onClick={finish} data-check-readiness>
                  {review.completedAt ? "View decision" : "Go to Finish"}<ArrowRight data-icon="inline-end" aria-hidden />
                </Button>
              ) : approved ? (
                <span className="text-sm text-fg-muted" data-all-reviewed>All items approved.</span>
              ) : stale ? (
                <Button variant={nextVariant} size="choice" className="w-fit min-w-0 max-w-full" onClick={() => onItem(stale.id)} data-continue>
                  <span className="line-clamp-2 min-w-0 wrap-anywhere">Recheck changed item · {titles.get(stale.id)}</span>
                  <ArrowRight data-icon="inline-end" aria-hidden />
                </Button>
              ) : onNext === null ? (
                <div className="flex flex-wrap items-center gap-2" data-all-reviewed>
                  {discussion ? <Button variant={nextVariant} onClick={() => onComments(discussion)}>
                    {discussion === "waiting" ? (messages.waiting === 1 ? "Review reply" : "Review replies") :
                      discussion === "working" ? "View messages awaiting replies" : "View open comments"}
                    <ArrowRight data-icon="inline-end" aria-hidden />
                  </Button> : outstanding && <Button onClick={() => onItem(outstanding.id)}>
                    Revisit item <ArrowRight data-icon="inline-end" aria-hidden />
                  </Button>}
                </div>
              ) : (
                <Button variant={nextVariant} onClick={onNext} data-continue>
                  {t.none < t.total ? "Continue reviewing" : "Start reviewing"}
                  <ArrowRight data-icon="inline-end" aria-hidden />
                </Button>
              )}
            </div>
          ))}
          {guided && (
            <>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-muted tabular-nums">
                <span>Items · {t.approved} of {t.total} approved</span>
                {t.stale > 0 && <span className="text-warning">{t.stale} changed since approval</span>}
                {!!review.files.length && review.files.every(f => f.coverage) && <span>{fileCount} of {review.files.length} {review.files.length === 1 ? "file" : "files"} approved</span>}
                {gaps.length > 0 && <button type="button" onClick={onUncovered} data-show-uncovered data-banner="uncovered"
                  className="rounded-sm font-medium text-accent outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
                  {gaps.length} {gaps.length === 1 ? "file" : "files"} with evidence gaps
                </button>}
                {!attention && activity}
              </div>
              {waiting && !progress?.active && <p role="status" className="text-sm text-fg-muted">{writerStatus}. {checkWriter}</p>}
              {writerLine}
              {(review.chains.length > 0 || review.itemChains.length > 0) && <CommentCounts review={review} onComments={onComments} />}
              <ReviewIndex key={review.review.id} review={review} memory={memory} onItem={onItem}
                onFile={path => onViewer(sourceLink(path, null))} />
            </>
          )}
        </section>
      )}

      {review.chapters.length > 0 && (
        <section className="grid min-w-0 gap-3" aria-label="Chapters" data-section="chapters">
          <h2 className="text-base font-semibold">Chapters</h2>
          <ul className={guided ? "grid min-w-0 divide-y divide-border" : "grid-cards grid gap-3"}>
            {review.chapters.map((c) => {
              const items = review.items.filter((i) => i.chapter === c.n);
              const ct = tallyOf(items);
              const seen = guided && reading?.ready ? items.filter(entry => reading.read.has(entry.id)).length : 0;
              const flagged = items.filter(item => cautions.has(item.id)).length;
              const first = (guided && reading?.ready ? items.find(i => unread(i.id)) : undefined) ?? items.find(unreviewed) ?? items[0];
              const body = (
                <>
                  <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                    <span className="text-xs text-fg-muted tabular-nums">Chapter {c.n}{c.ready ? "" : " · to come"}</span>
                    <span className="text-base font-semibold">{plainProse(c.title)}</span>
                    {guided && flagged > 0 && <span className="inline-flex items-center gap-1 text-xs font-medium text-warning">
                      <TriangleAlert aria-hidden className="size-3.5" />{flagged} worth checking
                    </span>}
                  </span>
                  <span className="text-sm text-fg-muted">
                    <Prose text={c.blurb} />
                  </span>
                  {c.ready && (
                    <span className="mt-auto grid gap-1.5">
                      {!guided && <Meter tally={ct} />}
                      <span className="text-xs text-fg-muted tabular-nums" data-chapter-count>
                        {seen > 0 && `${seen} of ${items.length} seen · `}
                        {review.privateRuntime ? `${ct.approved} of ${ct.total} approved${ct.stale ? " · " + ct.stale + " changed since approval" : ""}` : tallyCounts(ct, "changed").join(" · ")}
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
                      className={guided
                        ? "flex min-w-0 flex-col gap-1 rounded-md px-2 py-3 text-left wrap-anywhere outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
                        : "flex min-w-0 flex-col gap-1 rounded-lg bg-card p-4 text-left shadow-xs ring-1 ring-border outline-none hover:shadow-sm hover:ring-border-strong focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-muted"}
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

      {!review.privateRuntime && (open.length > 0 || past.length > 0) && (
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

      {!guided && uncovered.length > 0 && review.items.length > 0 && (
        <Callout
          tone="warning"
          heading={`${uncovered.length} changed file${uncovered.length === 1 ? " isn't" : "s aren't"} covered by any item`}
          actions={
            <Button variant="ghost" onClick={onUncovered} data-show-uncovered>
              Show them
            </Button>
          }
          data-banner="uncovered"
        >
          <p>They changed on {tip} after the review was written, or were left out of it. Nothing here describes them yet.</p>
          {!settled && <p>Sync in the sidebar asks the author to cover them.</p>}
        </Callout>
      )}

      {review.privateRuntime && tighten?.button && (
        <details className="grid min-w-0 gap-2 text-sm text-fg-muted">
          <summary className="cursor-pointer rounded-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">Refine this review</summary>
          <p>Ask the writer to clarify the prose and suggest a reading order. Your decisions stay in place.</p>
          <Button variant="outline" disabled={tightening || !!writing} onClick={sendTighten} data-send-tighten>Refine with the writer</Button>
        </details>
      )}
      {review.privateRuntime && tighten && !tighten.button && <p className="text-sm text-fg-muted" data-banner="tighten">
        The writer is refining the review. Your decisions stay in place.
      </p>}
      {tighten !== null && !review.privateRuntime && (
        <div ref={tightenBanner} tabIndex={-1} className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring" data-banner="tighten" data-tighten={tighten.button ? "offered" : "working"}>
          <Callout
            tone="info"
            heading={tighten.heading}
            actions={
              tighten.button && (
                <Button disabled={tightening} onClick={sendTighten} data-send-tighten>
                  Tighten
                </Button>
              )
            }
          >
            {tighten.why !== null && <p data-tighten-why>{tighten.why}</p>}
            <p data-tighten-keeps>{tighten.keeps}</p>
            {tighten.wait !== null && <p data-tighten-wait>{tighten.wait}</p>}
          </Callout>
        </div>
      )}

      {review.items.length > 0 && <ReviewComments api={api} review={review} act={act} tell={tell} refresh={refresh} showNotice={showNotice} onItem={onItem} asked={chainAsked} onAsked={onChainAsked} onShow={onChain} />}

      {(!review.privateRuntime || review.items.length > 0) && <details open={!guided} data-section="keys" className="min-w-0">
        <summary className="cursor-pointer rounded-md text-sm font-medium text-fg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring">Keyboard shortcuts</summary>
        <dl className="grid-keys grid items-baseline gap-x-4 gap-y-1.5 text-sm">
          {(review.privateRuntime ? PRIVATE_KEYS : KEYS).map(([keys, does]) => (
            <Fragment key={keys}>
              <dt className="flex justify-end">
                <Kbd>{keys}</Kbd>
              </dt>
              <dd className="min-w-0 text-fg-muted">{does}</dd>
            </Fragment>
          ))}
        </dl>
      </details>}

      {!review.privateRuntime && (!guided || review.pr) && <PrDescriptionSection review={review} say={say} showNotice={showNotice} />}
      {live}
    </div>
  );
}
