import { ChevronRight, FileDiff, GitCommitHorizontal, MessageCircleQuestion, TriangleAlert } from "lucide-react";
import { useId, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Count } from "@/components/ui/count";
import { PageHeader } from "@/components/ui/page-header";
import { BlockedHint, Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import { isOpen, REWRITE_MESSAGE, STATUS_LABEL } from "../core/machines";
import { SECTION_HEADING, type ChainN, type Diagram, type DiagramSide, type Excerpt, type FoldId, type ItemContent, type ItemId, type ItemView, type Quote, type ReviewView, type UserAction, type SectionId, type Shot, type StoredImage, type ThreadMode } from "../core/types";
import type { Api } from "./api";
import type { PageShift } from "./chainPage";
import { AnswerButton, ChainLayer, CommentsFoot, type ChainHandle } from "./Chains";
import { lineDiff } from "./diff";
import { DiveLayer, SectionDives, type DiveHandle } from "./Dives";
import { plainProse } from "../core/voice";
import type { Notice } from "./notice";
import { Absent, BlobImage, CodeBox, Lines, PathText, Points, Prose, Section } from "./page";
import { foldsOf, riskOf, sectionAttr, skimShot, type Fold } from "./sections";
import { DiveMark, STATUS, Tag, type Tone } from "./status";
import { ClosedThreads, ThreadLine, type Act, type OpenBranchDiff } from "./Threads";
import { ago } from "./time";
import { useDark } from "./useBlob";
import { VsCodeIcon } from "./VsCodeIcon";
import type { Side, ViewerState } from "./Viewer";

/** Why a tool on the item's header is off, or null when it is on. */
function editorBlock(review: ReviewView, item: ItemView): string | null {
  if (review.review.settledAt !== null) return "This review is settled. Bring it back to open its files.";
  if (review.tipCheckout === null) return `No checkout has ${review.review.tip} out, so the tip's files aren't on disk to open.`;
  return item.files.length === 0 ? "This item names no files." : null;
}

/** The item's files in VS Code, and its diffs in the panel, a tab each. */
function ItemTools({ api, review, item, showNotice, onAllDiffs }: { api: Api; review: ReviewView; item: ItemView; showNotice: (notice: Notice) => void; onAllDiffs: () => void }) {
  const [opening, setOpening] = useState(false);
  const diffs = item.files.filter((f) => f.change !== null).length;
  const editorOff = editorBlock(review, item);
  const diffsOff = review.review.settledAt !== null ? "This review is settled, so its diffs aren't read." : diffs === 0 ? "The review's diff changes none of this item's files." : null;
  const openEditor = async () => {
    setOpening(true);
    const r = await api.openEditor(review.review.id, item.id);
    setOpening(false);
    if (!r.ok) showNotice({ title: "Couldn't open VS Code", detail: r.error.message });
  };
  const editor = (
    <Button variant="ghost" size="icon" aria-label="Open the item's files in VS Code" disabled={editorOff !== null || opening} onClick={() => void openEditor()} data-open-editor>
      <VsCodeIcon aria-hidden />
    </Button>
  );
  const all = (
    <Button variant="ghost" size="icon" aria-label="Open the item's diffs in the panel" disabled={diffsOff !== null} onClick={onAllDiffs} data-open-diffs>
      <FileDiff aria-hidden />
    </Button>
  );
  return (
    <span className="flex shrink-0 items-center gap-1" data-item-tools>
      {editorOff !== null ? (
        <BlockedHint name="Open in VS Code" label={editorOff} side="bottom">
          {editor}
        </BlockedHint>
      ) : (
        <Hint label={`Open the item's ${item.files.length === 1 ? "file" : `${item.files.length} files`} in VS Code`} side="bottom">
          {editor}
        </Hint>
      )}
      {diffsOff !== null ? (
        <BlockedHint name="Open the diffs" label={diffsOff} side="bottom">
          {all}
        </BlockedHint>
      ) : (
        <Hint label={`Open the item's ${diffs === 1 ? "diff" : `${diffs} diffs`} in the panel, a tab each`} side="bottom">
          {all}
        </Hint>
      )}
    </span>
  );
}

/**
 * A section's heading or first words, which take the focus when the dive the user removed was the last thing under them. No
 * key reaches it, so the ring shows only then.
 */
const LANDING = "rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** A thread started for the user from a banner, with words they didn't have to type. */

function rulingTags(content: ItemContent<StoredImage>): { readonly label: string; readonly tone: Tone | "plain" }[] {
  if (content.ruling === "ruled") {
    return content.partly
      ? [
          { label: "Ruled in part", tone: "success" },
          { label: "Part not ruled", tone: "info" },
        ]
      : [{ label: "You ruled on this", tone: "success" }];
  }
  return content.ruling === "attributed" ? [{ label: "Attributed to you, no quote", tone: "warning" }] : [{ label: "Not ruled", tone: "info" }];
}

function QuoteBlock({ quote: q }: { quote: Quote }) {
  const meta = [q.date, q.source].filter((x): x is string => x !== null).join(" · ");
  return q.answer !== null ? (
    <div className="grid min-w-0 gap-0.5 border-l-2 border-success pl-3" data-quote="said">
      {q.question !== null && (
        <span className="text-sm text-fg-muted">
          Asked: <Prose text={q.question} />
        </span>
      )}
      <span className="text-sm">
        You: <q className="font-semibold">{q.answer}</q>
      </span>
      {meta !== "" && <span className="text-xs text-fg-muted wrap-anywhere">{meta}</span>}
    </div>
  ) : (
    <div className="grid min-w-0 gap-0.5 border-l-2 border-warning pl-3" data-quote="recorded">
      <span className="text-sm text-fg-muted">Recorded as your decision, without your words</span>
      {q.question !== null && (
        <span className="text-sm">
          <Prose text={q.question} />
        </span>
      )}
      {meta !== "" && <span className="text-xs text-fg-muted wrap-anywhere">{meta}</span>}
    </div>
  );
}

function ShotPair({
  api,
  shot,
  index,
  viewing,
  onOpen,
  base,
  tip,
}: {
  api: Api;
  shot: Shot<StoredImage>;
  index: number;
  /** The side the viewer shows of this pair, if it shows it. */
  viewing: Side | null;
  onOpen: (index: number, side: Side) => void;
  base: string;
  tip: string;
}) {
  const label = plainProse(shot.label);
  const figure = (side: "before" | "after") => {
    const image = shot[side];
    const on = viewing !== null && (viewing === side || viewing === "both");
    return (
      <figure className="grid min-w-0 content-start gap-1.5" data-side={side}>
        <figcaption className="text-xs font-medium text-fg-muted">{side === "before" ? `Before · ${base}` : `After · ${tip}`}</figcaption>
        {image === null ? (
          <Absent>{side === "before" ? `No picture of this on ${base}.` : "No screenshot."}</Absent>
        ) : (
          <button
            type="button"
            onClick={() => onOpen(index, side)}
            aria-pressed={on}
            aria-label={`Open ${side}: ${label}`}
            className="block max-h-thumb cursor-zoom-in overflow-hidden rounded-md ring-1 ring-border outline-none hover:ring-border-strong focus-visible:ring-2 focus-visible:ring-ring aria-pressed:ring-2 aria-pressed:ring-accent"
            data-shot-open={index}
          >
            <BlobImage api={api} image={image} alt={`${side === "before" ? "Before" : "After"}: ${label}`} className="block h-auto w-full" />
          </button>
        )}
      </figure>
    );
  };
  return (
    <div className="grid min-w-0 gap-2" data-shot={index}>
      <p className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium">
        <span className="min-w-0 wrap-anywhere">
          <Prose text={shot.label} />
        </span>
        {shot.same && <Tag>No pixel differs</Tag>}
      </p>
      <div className="grid-pair grid gap-3">
        {figure("before")}
        {figure("after")}
      </div>
      {shot.note !== null && (
        <p className="text-xs text-fg-muted">
          <Prose text={shot.note} />
        </p>
      )}
    </div>
  );
}

function DiagramBox({ api, side, label, dark, absent }: { api: Api; side: DiagramSide<StoredImage> | null; label: string; dark: boolean; absent: string }) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <span className="text-xs font-medium text-fg-muted">{label}</span>
      {side === null ? (
        <Absent>{absent}</Absent>
      ) : side.kind === "text" ? (
        <pre className="tab-2 min-w-0 overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs/relaxed">{side.src}</pre>
      ) : (
        <div className="min-w-0 overflow-x-auto rounded-md p-3 ring-1 ring-border" data-diagram>
          <BlobImage api={api} image={dark ? (side.dark ?? side.light) : side.light} alt={`${label}: how it fits together`} className="block h-auto max-w-none" />
        </div>
      )}
    </div>
  );
}

function ExcerptBlock({ excerpt: x, base, changed, viewing, onDiff }: { excerpt: Excerpt; base: string; changed: boolean; viewing: boolean; onDiff: (path: string) => void }) {
  const [keptBefore, keptAfter] = useMemo(() => (x.before !== null && x.after !== null ? lineDiff(x.before.split("\n"), x.after.split("\n")) : [null, null]), [x.before, x.after]);
  return (
    <div className="grid min-w-0 gap-2" data-excerpt={x.file}>
      <div className="flex min-w-0 items-center gap-2">
        <PathText path={x.file} className="flex-1" />
        {changed && (
          <Button size="xs" aria-pressed={viewing} onClick={() => onDiff(x.file)} data-diff-open={x.file}>
            Full diff
          </Button>
        )}
      </div>
      <p className="text-sm">
        <Prose text={x.caption} />
      </p>
      <div className="grid-pair grid gap-3">
        {x.before === null ? <Absent>{`New: nothing here on ${base}.`}</Absent> : <CodeBox label="Before" text={x.before} kept={keptBefore} tint="diff-del" />}
        {x.after === null ? <Absent>Removed: nothing here now.</Absent> : <CodeBox label="After" text={x.after} kept={keptAfter} tint="diff-add" />}
      </div>
    </div>
  );
}

function Architecture({ api, arch, base, tip }: { api: Api; arch: Diagram<StoredImage>; base: string; tip: string }) {
  const dark = useDark();
  return (
    <>
      {arch.caption !== null && (
        <p className="max-w-sheet text-sm">
          <Prose text={arch.caption} />
        </p>
      )}
      <DiagramBox api={api} side={arch.before} label={`Before · ${base}`} dark={dark} absent="Nothing here before." />
      <DiagramBox api={api} side={arch.after} label={`After · ${tip}`} dark={dark} absent="Nothing here now." />
    </>
  );
}

/**
 * One fold of the page: a row that names the section and, while it is shut, says in a line what is inside. Open, the
 * row keeps its heading and the body shows under it. The preview keeps its whole text in the page, which can be a
 * paragraph, so the button is named by the heading alone and the preview is its description. A shut fold with a dive
 * that asks the user a question carries the mark the sidebar gives its item.
 */
function FoldRow({ fold, open, onOpen, children }: { fold: Fold; open: boolean; onOpen: (open: boolean) => void; children: ReactNode }) {
  const id = useId();
  const [heading, preview] = [`${id}-heading`, `${id}-preview`];
  return (
    <Collapsible open={open} onOpenChange={onOpen} render={<section className="min-w-0 border-b border-border last:border-b-0" {...sectionAttr(fold.id)} data-fold={open ? "open" : "shut"} />}>
      <h2 className="min-w-0">
        <CollapsibleTrigger
          aria-labelledby={heading}
          aria-describedby={open ? undefined : preview}
          className="group/fold flex h-10 w-full min-w-0 items-center gap-2 px-4 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          data-fold-toggle
        >
          <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-muted transition-transform group-data-[panel-open]/fold:rotate-90" />
          <span id={heading} className="shrink-0 text-base font-semibold">
            {fold.heading}
          </span>
          {!open && (
            <Truncate id={preview} className="flex-1 text-sm text-fg-muted" data-fold-preview>
              {fold.preview}
            </Truncate>
          )}
          {!open && fold.asking && <DiveMark mark="asking" />}
        </CollapsibleTrigger>
      </h2>
      <CollapsibleContent className="grid min-w-0 gap-3 px-4 pt-1 pb-4">{children}</CollapsibleContent>
    </Collapsible>
  );
}

/**
 * One review item, read top down. The skim layer is what the user decides from: the summary, the first screenshot pair, the
 * questions that need them and the two costliest risks. Everything else is a fold that starts shut and stays open, on
 * every item, once they open it. Comments, then the item's threads, close the page. Each section ends with the dives the
 * user started from its words. The dive layer the page sits in gives a selection its buttons, and the chain layer inside
 * it draws the comments: a marker on the content's edge for each chain on a selection, the box and the cards.
 */
export function ItemPage({
  api,
  review,
  item,
  now,
  act,
  tell,
  refresh,
  showNotice,
  dives,
  viewer,
  onViewer,
  onAllDiffs,
  chainAsked,
  onChainAsked,
  onChain,
  onItem,
  onShift,
  mode,
  openFolds,
  onFold,
  position,
}: {
  api: Api;
  review: ReviewView;
  item: ItemView;
  now: number;
  act: Act;
  /** Sends an action with no notice, and answers why the server refused it, or null. */
  tell: (action: UserAction) => Promise<string | null>;
  /** Reads the item again. */
  refresh: () => void;
  showNotice: (notice: Notice) => void;
  /** What the `D` and `C` keys reach the dive layer through. */
  dives: Ref<DiveHandle>;
  viewer: ViewerState | null;
  onViewer: (state: ViewerState | null) => void;
  /** Opens a tab in the panel for each of the item's files the review's diff changes, in place of the tabs it had. */
  onAllDiffs: () => void;
  /** A chain of this item asked to open, until the chain layer meets the ask or drops it with `onChainAsked`. */
  chainAsked: ChainN | null;
  onChainAsked: () => void;
  /** Asks for a chain to open on its item, as the header's dropdown does. */
  onChain: (item: ItemId, n: ChainN) => void;
  onItem: (item: ItemId) => void;
  onShift: (shift: PageShift) => void;
  /** The mode the overview's composer is on, which a thread started from a banner takes. */
  mode: ThreadMode;
  /** The folds the user has open, on this item and every other. */
  openFolds: readonly FoldId[];
  onFold: (fold: FoldId, open: boolean) => void;
  /** The item's place in the order the user walks the items in, from 0. With In order on that is the reading order. */
  position: number;
}) {
  const c = item.content;
  const { base, tip } = review.review;
  const settled = review.review.settledAt !== null;
  const chapter = review.chapters.find((ch) => ch.n === c.chapter);
  const open = item.threads.filter((t) => isOpen(t.phase.kind));
  const closed = item.threads.filter((t) => !isOpen(t.phase.kind));
  const changes = new Map(item.files.map((f) => [f.path, f.change]));
  const diffOn = (path: string) => viewer?.kind === "diff" && viewer.thread === null && viewer.path === path;
  // A dive's snippet can name a file the item doesn't cover, and then the diff steps through no item's files.
  const openDiff = (path: string) => onViewer(diffOn(path) ? null : { kind: "diff", path, thread: null, item: changes.has(path) ? item.id : null });
  const hasDives = (section: SectionId) => item.dives.some((dive) => dive.section === section);
  const openBranch: OpenBranchDiff = (path, thread) =>
    onViewer(viewer?.kind === "diff" && viewer.thread === thread && viewer.path === path ? null : { kind: "diff", path, thread, item: item.id });
  const openShot = (index: number, side: Side) => {
    const shot = c.shots[index];
    const both = shot !== undefined && shot.before !== null && shot.after !== null;
    onViewer({ kind: "shot", item: item.id, index, side: both && viewer?.kind === "shot" ? viewer.side : side });
  };
  const pair = (shot: Shot<StoredImage>, index: number) => (
    <ShotPair key={index} api={api} shot={shot} index={index} viewing={viewer?.kind === "shot" && viewer.item === item.id && viewer.index === index ? viewer.side : null} onOpen={openShot} base={base} tip={tip} />
  );
  const status = STATUS[item.status];
  const written = item.revision.thread === null ? `Written ${ago(item.revision.at, now)}` : `Rewritten by thread ${item.revision.thread}, ${ago(item.revision.at, now)}`;
  const earlier = item.history.length === 0 ? null : `${item.history.length} earlier version${item.history.length === 1 ? "" : "s"}`;
  const shot = skimShot(c);
  const risk = riskOf(c.cons);
  const chains = useRef<ChainHandle>(null);

  const foldBody = (id: FoldId): ReactNode => {
    switch (id) {
      case "ruling":
        return (
          <>
            {c.quotes.map((q, i) => (
              <QuoteBlock key={i} quote={q} />
            ))}
            {c.notRuled.length > 0 && (
              <div className="grid min-w-0 gap-1.5">
                <p className="text-sm font-medium">Decided without a ruling</p>
                <Points items={c.notRuled} className="max-w-sheet" />
              </div>
            )}
          </>
        );
      case "shots":
        return c.shots.slice(1).map((s, i) => pair(s, i + 1));
      case "arch":
        return c.arch !== null && <Architecture api={api} arch={c.arch} base={base} tip={tip} />;
      case "excerpts":
        return c.excerpts.map((x, i) => <ExcerptBlock key={i} excerpt={x} base={base} changed={(changes.get(x.file) ?? null) !== null} viewing={diffOn(x.file)} onDiff={openDiff} />);
      case "weigh":
        return (
          <div className="grid-pair grid min-w-0 gap-4">
            <div className="grid min-w-0 content-start gap-2">
              <h3 className="text-sm font-semibold text-success">For</h3>
              {c.pros.length > 0 ? <Points items={c.pros} /> : <p className="text-sm text-fg-muted">Nothing listed.</p>}
            </div>
            <div className="grid min-w-0 content-start gap-2">
              <h3 className="text-sm font-semibold text-danger">Against</h3>
              {c.cons.length > 0 ? <Points items={c.cons} /> : <p className="text-sm text-fg-muted">Nothing listed.</p>}
            </div>
          </div>
        );
      case "tests":
        return (
          <ul className="grid min-w-0">
            {c.tests.map((t, i) => (
              <li key={i} className="grid-facts grid min-w-0 gap-4 border-b border-border py-2 first:pt-0 last:border-b-0 last:pb-0" data-test={i}>
                <div className="grid min-w-0 content-start gap-1">
                  <span className="flex min-w-0 items-start gap-2 text-sm">
                    <Tag>{t.kind ?? "test"}</Tag>
                    <span className="min-w-0 wrap-anywhere">{t.name}</span>
                  </span>
                  <PathText path={t.file} className="text-fg-muted" />
                </div>
                <div className="grid min-w-0 content-start gap-1 text-sm">
                  <span className="wrap-anywhere">
                    <Prose text={t.proves} />
                  </span>
                  {t.mutation !== null && (
                    <span className="text-xs text-fg-muted wrap-anywhere">
                      Put back: <Prose text={t.mutation} />
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        );
      case "files":
        return (
          <>
            <p className="text-xs text-fg-muted">
              {review.git.kind === "ok"
                ? "Read from git now. Full diff opens the whole of a file's change in the panel on the right."
                : settled
                  ? "This review is settled, so git isn't read for it, and line counts and diffs are missing."
                  : "Git can't be read just now, so line counts and diffs are missing."}
            </p>
            <ul className="grid min-w-0">
              {item.files.map((f) => (
                <li key={f.path} className="flex min-w-0 items-center gap-3 border-b border-border py-1.5 first:pt-0 last:border-b-0 last:pb-0" data-file={f.path}>
                  <PathText path={f.path} className="flex-1" />
                  {f.change === null ? (
                    <span className="shrink-0 text-xs text-fg-muted">{review.git.kind === "ok" ? "No longer changed" : ""}</span>
                  ) : (
                    <>
                      <Lines change={f.change} />
                      <Button size="xs" aria-pressed={diffOn(f.path)} onClick={() => openDiff(f.path)} data-diff-open={f.path}>
                        Full diff
                      </Button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </>
        );
      case "history":
        return (
          <>
            {c.history !== null && (
              <p className="max-w-sheet text-sm/relaxed wrap-anywhere">
                <Prose text={c.history} />
              </p>
            )}
            {earlier !== null && <p className="text-xs text-fg-muted">{earlier}</p>}
          </>
        );
      default:
        return id satisfies never;
    }
  };
  const folds = foldsOf(item);
  const [showShot, showNeeds, showRisk] = [shot !== null || hasDives("shot"), c.open.length > 0 || hasDives("needs"), c.cons.length > 0 || hasDives("risk")];

  return (
    <DiveLayer
      key={item.id}
      ref={dives}
      api={api}
      review={review}
      item={item}
      act={act}
      tell={tell}
      refresh={refresh}
      showNotice={showNotice}
      viewing={viewer?.kind === "diff" && viewer.thread === null ? viewer.path : null}
      onDiff={openDiff}
      openFolds={openFolds}
      onFold={onFold}
      onComment={(from) => chains.current?.comment(from)}
    >
      <ChainLayer ref={chains} api={api} review={review} item={item} act={act} tell={tell} refresh={refresh} showNotice={showNotice} asked={chainAsked} onAsked={onChainAsked} onShow={(n) => onChain(item.id, n)} onItem={onItem} onShift={onShift}>
        {item.approval.state === "stale" && (
          <Callout
            tone="warning"
            heading="Changed since you approved"
            actions={
              <Button onClick={() => void act({ kind: "approve", item: item.id })} data-approve-again>
                Approve as it is now
              </Button>
            }
            data-banner="stale"
          >
            <p>Later commits touched this item's files after you approved it, {ago(item.approval.at, now)}. Look again, then approve it or say what should change in Comments.</p>
          </Callout>
        )}
        {item.freshness === "behind" && (
          <Callout
            tone="warning"
            heading="These words are behind the code"
            actions={
              <Button onClick={() => void act({ kind: "start_thread", scope: { kind: "item", item: item.id }, message: REWRITE_MESSAGE, mode })} data-rewrite>
                Start a thread to rewrite it
              </Button>
            }
            data-banner="behind"
          >
            <p>
              The code on {tip} moved after this item was written, and nobody has rewritten it. The files and diffs below are live; the summary, excerpts and screenshots may not be.
            </p>
          </Callout>
        )}
        {item.freshness === "pending" && (
          <Callout tone="info" heading="These words describe a thread's branch" data-banner="pending">
            <p>
              {tip} doesn't have that work yet, so the diffs below show the tip without it. The item reads true once the branch is merged.
            </p>
          </Callout>
        )}
        {item.changedFor.map(({ chain, item: on }) => (
          <p key={chain} className="flex min-w-0 items-baseline gap-1.5 text-sm text-fg-muted" data-changed-for={chain}>
            <GitCommitHorizontal aria-hidden className="size-3.5 shrink-0 self-center" />
            <span className="min-w-0 wrap-anywhere">
              Changed for a comment on{" "}
              {on === null ? (
                "the whole review"
              ) : (
                <button type="button" onClick={() => onChain(on.id, chain)} className="rounded-sm text-left font-medium text-fg outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" data-changed-for-item={on.id}>
                  {plainProse(on.title)}
                </button>
              )}
            </span>
          </p>
        ))}

        <header className="grid min-w-0 gap-3" data-item-head>
          <div className="flex min-w-0 items-start gap-4">
            <div className="min-w-0 flex-1">
              <PageHeader
                heading={<Prose text={c.title} />}
                description={
                  <span>
                    Chapter {c.chapter}
                    {chapter === undefined ? "" : ` · ${plainProse(chapter.title)}`} · item {position + 1} of {review.items.length}
                  </span>
                }
              />
            </div>
            <ItemTools api={api} review={review} item={item} showNotice={showNotice} onAllDiffs={onAllDiffs} />
          </div>
          <div className="flex flex-wrap gap-1.5" data-item-tags>
            <Tag tone={item.status === "none" ? "plain" : status.tone} data-status={item.status}>
              {STATUS_LABEL[item.status]}
            </Tag>
            {rulingTags(c).map((t) => (
              <Tag key={t.label} tone={t.tone}>
                {t.label}
              </Tag>
            ))}
            <Tag>{c.visible ? "Users see this" : "Under the hood"}</Tag>
          </div>
          <p className="text-xs text-fg-muted" data-item-written>
            {written}
            {item.revision.note !== null && item.revision.thread !== null ? ` · ${plainProse(item.revision.note)}` : ""}
            {earlier === null ? "" : ` · ${earlier}`}
          </p>
          <div className="grid min-w-0 gap-3" {...sectionAttr("summary")}>
            <p className={cn("max-w-sheet text-base/relaxed wrap-anywhere", LANDING)} tabIndex={-1} data-section-heading data-item-summary>
              <Prose text={c.summary} />
            </p>
            <SectionDives section="summary" />
          </div>
        </header>

        {(showShot || showNeeds || showRisk) && (
          <div className="grid min-w-0 gap-4 rounded-lg bg-card p-4 shadow-xs ring-1 ring-border" data-skim>
            {showShot && (
              <div className="grid min-w-0 gap-2" {...sectionAttr("shot")}>
                {/* With a picture or a reason under it, only a screen reader needs the heading. With dives alone, the user does too. */}
                <h2 className={cn(LANDING, shot === null ? "text-base font-semibold" : "sr-only")} tabIndex={-1} data-section-heading>
                  {SECTION_HEADING.shot}
                </h2>
                {shot !== null && shot.pair !== null && pair(shot.pair, 0)}
                {shot !== null && shot.reason !== null && (
                  <p className="text-sm text-fg-muted" data-no-shots>
                    <Prose text={shot.reason} />
                  </p>
                )}
                <SectionDives section="shot" />
              </div>
            )}
            {(showNeeds || showRisk) && (
              <div className={cn("grid-pair grid min-w-0 gap-4", showShot && "border-t border-border pt-4")}>
                {showNeeds && (
                  <section className="grid min-w-0 content-start gap-2" {...sectionAttr("needs")}>
                    <h2 className={cn("flex items-center gap-1.5 text-base font-semibold", LANDING)} tabIndex={-1} data-section-heading>
                      <MessageCircleQuestion aria-hidden className="size-4 shrink-0 text-accent" />
                      {SECTION_HEADING.needs}
                    </h2>
                    <ul className="grid min-w-0 gap-2 empty:hidden">
                      {c.open.map((question, i) => (
                        <li key={i} className="flex min-w-0 items-start gap-3 border-b border-border pb-2 last:border-b-0 last:pb-0" data-question={i}>
                          <p className="max-w-sheet min-w-0 flex-1 text-sm/relaxed wrap-anywhere">
                            <Prose text={question} />
                          </p>
                          <AnswerButton question={question} />
                        </li>
                      ))}
                    </ul>
                    <SectionDives section="needs" />
                  </section>
                )}
                {showRisk && (
                  <section className="grid min-w-0 content-start gap-2" {...sectionAttr("risk")}>
                    <h2 className={cn("flex items-center gap-1.5 text-base font-semibold", LANDING)} tabIndex={-1} data-section-heading>
                      <TriangleAlert aria-hidden className="size-4 shrink-0 text-warning" />
                      {SECTION_HEADING.risk}
                    </h2>
                    {risk.shown.length > 0 && <Points items={risk.shown} />}
                    {risk.more !== null && (
                      <p className="text-xs text-fg-muted" data-risk-more>
                        {risk.more}
                      </p>
                    )}
                    <SectionDives section="risk" />
                  </section>
                )}
              </div>
            )}
          </div>
        )}

        {folds.length > 0 && (
          <div className="min-w-0 overflow-hidden rounded-lg bg-card shadow-xs ring-1 ring-border" data-folds>
            {folds.map((fold) => (
              <FoldRow key={fold.id} fold={fold} open={openFolds.includes(fold.id)} onOpen={(next) => onFold(fold.id, next)}>
                {fold.empty ? (
                  <p className="text-sm text-fg-muted" data-fold-empty>
                    Nothing here now.
                  </p>
                ) : (
                  foldBody(fold.id)
                )}
                <SectionDives section={fold.id} />
              </FoldRow>
            ))}
          </div>
        )}

        <CommentsFoot item={item} />

        {item.threads.length > 0 && (
          <Section heading="Threads" aside={<Count>{open.length === 0 ? "none open" : `${open.length} open`}</Count>} data-section="threads" data-no-dive>
            {open.length > 0 && (
              <ul className="grid min-w-0">
                {open.map((t) => (
                  <ThreadLine key={t.n} thread={t} tip={tip} act={act} onDiff={openBranch} viewing={viewer?.kind === "diff" && viewer.thread === t.n ? viewer.path : null} settled={settled} />
                ))}
              </ul>
            )}
            {closed.length > 0 && (
              <ClosedThreads count={closed.length}>
                {closed.map((t) => (
                  <ThreadLine key={t.n} thread={t} tip={tip} act={act} onDiff={openBranch} viewing={viewer?.kind === "diff" && viewer.thread === t.n ? viewer.path : null} settled={settled} />
                ))}
              </ClosedThreads>
            )}
          </Section>
        )}
      </ChainLayer>
    </DiveLayer>
  );
}
