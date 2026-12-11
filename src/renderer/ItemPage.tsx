import { ChevronRight, FileDiff, GitCommitHorizontal, MessageCircleQuestion } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Count } from "@/components/ui/count";
import { PageHeader } from "@/components/ui/page-header";
import { BlockedHint, Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import { isOpen, STATUS_LABEL } from "../core/machines";
import { SECTION_HEADING, type ChainN, type Diagram, type DiagramSide, type FoldId, type ItemContent, type ItemId, type ItemView, type Quote, type ReviewView, type UserAction, type StoredImage } from "../core/types";
import { plainProse } from "../core/voice";
import type { Api } from "./api";
import type { PageShift } from "./chainPage";
import { AnswerButton, ChainLayer, CommentsFoot, type ChainHandle } from "./Chains";
import { DiveLayer, SectionDives, type DiveHandle } from "./Dives";
import { Evidence } from "./Evidence";
import type { Notice } from "./notice";
import { Absent, BlobImage, PageSection, Points, Prose, Section } from "./page";
import { pageOf, sectionAttr, type Fold, type OutlineEntry } from "./sections";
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
 * One row of Also on file: a row that names the section and, while it is shut, says in a line what is inside. Open, the
 * row keeps its heading and the body shows under it. The preview keeps its whole text in the page, which can be a
 * paragraph, so the button is named by the heading alone and the preview is its description. A shut fold with a dive
 * that asks the user a question carries the mark the sidebar gives its item.
 */
function FoldRow({ fold, open, onOpen, children }: { fold: Fold; open: boolean; onOpen: (open: boolean) => void; children: ReactNode }) {
  const id = useId();
  const [heading, preview] = [`${id}-heading`, `${id}-preview`];
  return (
    <Collapsible open={open} onOpenChange={onOpen} render={<section className="min-w-0 border-t border-border first:border-t-0" {...sectionAttr(fold.id)} data-fold={open ? "open" : "shut"} />}>
      <h3 className="min-w-0">
        <CollapsibleTrigger
          aria-labelledby={heading}
          aria-describedby={open ? undefined : preview}
          className="group/fold -mx-2 flex h-10 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          data-fold-toggle
        >
          <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-muted transition-transform group-data-[panel-open]/fold:rotate-90" />
          <span id={heading} className="shrink-0 text-base font-medium">
            {fold.heading}
          </span>
          {!open && (
            <Truncate id={preview} className="flex-1 text-xs text-fg-muted" data-fold-preview>
              {fold.preview}
            </Truncate>
          )}
          {!open && fold.asking && <DiveMark mark="asking" />}
        </CollapsibleTrigger>
      </h3>
      <CollapsibleContent className="grid min-w-0 gap-3 pt-1 pb-4">{children}</CollapsibleContent>
    </Collapsible>
  );
}

/** How far below the scroller's top a block's heading counts as in view, and where a press on the outline puts it. */
const OUTLINE_LINE = 16;

/**
 * The outline: the page's blocks by name, sticky beside them, with the one in view marked. A press scrolls to a block and
 * gives its heading the focus. It shows only while the page's column is wide enough to keep it beside the blocks.
 */
function Outline({ entries }: { entries: readonly OutlineEntry[] }) {
  const nav = useRef<HTMLElement>(null);
  const [here, setHere] = useState(0);
  const targets = entries.map((entry) => entry.target).join(",");
  const places = () => {
    const scroller = nav.current?.closest<HTMLElement>("[data-page-scroll]") ?? null;
    const page = nav.current?.closest<HTMLElement>("[data-item-page]") ?? null;
    return scroller === null || page === null ? null : { scroller, page };
  };
  useEffect(() => {
    const at = places();
    if (at === null) return;
    const { scroller, page } = at;
    const read = () => {
      const line = scroller.getBoundingClientRect().top + OUTLINE_LINE * 2;
      const tops = entries.map((entry) => page.querySelector(entry.target)?.getBoundingClientRect().top ?? Number.POSITIVE_INFINITY);
      const passed = tops.findLastIndex((top) => top <= line);
      // At the page's foot the last block is the one in view, though its top may never reach the line.
      const foot = scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
      setHere(foot ? entries.length - 1 : Math.max(passed, 0));
    };
    read();
    scroller.addEventListener("scroll", read, { passive: true });
    const sizes = new ResizeObserver(read);
    sizes.observe(page);
    return () => {
      scroller.removeEventListener("scroll", read);
      sizes.disconnect();
    };
  }, [targets]);
  const go = (entry: OutlineEntry) => {
    const at = places();
    const block = at?.page.querySelector<HTMLElement>(entry.target) ?? null;
    if (at === null || block === null) return;
    const top = block.getBoundingClientRect().top - at.scroller.getBoundingClientRect().top + at.scroller.scrollTop - OUTLINE_LINE;
    at.scroller.scrollTo({ top, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    block.querySelector<HTMLElement>("[data-section-heading]")?.focus({ preventScroll: true });
  };
  return (
    <nav ref={nav} aria-label="On this item" className="sticky top-6 hidden self-start pt-12 @outline:grid" data-no-dive data-outline>
      <ul className="grid gap-0.5">
        {entries.map((entry, i) => (
          <li key={entry.target} className="grid">
            <button
              type="button"
              aria-current={here === i ? "location" : undefined}
              onClick={() => go(entry)}
              className="border-l-2 border-border px-3 py-1 text-left text-base text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-ring aria-[current]:border-accent aria-[current]:font-semibold aria-[current]:text-fg"
              data-outline-to={entry.target}
            >
              {entry.label}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/**
 * Keeps the control whose press opened or closed the panel inside the page scroller's view. The panel takes its width
 * from the page's column, so the page reflows under the control. One that was in view when the panel opened or closed
 * is scrolled to the nearest edge of the view after, and one the user has since scrolled away from is left where it is.
 * `press` names the control as it is pressed, and `open` is whether the panel is open.
 */
function useKeepPressed(open: boolean): (from: HTMLElement | null) => void {
  const pressed = useRef<{ readonly el: HTMLElement; seen: boolean; readonly watch: IntersectionObserver } | null>(null);
  const press = (from: HTMLElement | null) => {
    pressed.current?.watch.disconnect();
    pressed.current = null;
    const scroller = from?.closest("[data-page-scroll]") ?? null;
    if (from === null || scroller === null) return;
    // Pressed, it is in view. The watch keeps that true until the user scrolls it away.
    const watch = new IntersectionObserver(
      (entries) => {
        const last = entries.at(-1);
        if (last !== undefined && pressed.current !== null) pressed.current.seen = last.isIntersecting;
      },
      { root: scroller },
    );
    pressed.current = { el: from, seen: true, watch };
    watch.observe(from);
  };
  useLayoutEffect(() => {
    const at = pressed.current;
    const scroller = at?.el.closest<HTMLElement>("[data-page-scroll]") ?? null;
    if (at === null || !at.seen || !at.el.isConnected || scroller === null) return;
    const bring = () => {
      const [view, box] = [scroller.getBoundingClientRect(), at.el.getBoundingClientRect()];
      const by = box.top < view.top ? box.top - view.top : box.bottom > view.bottom ? box.bottom - view.bottom : 0;
      if (by !== 0) scroller.scrollBy({ top: by, behavior: "instant" });
    };
    bring();
    // A picture that loads or a margin that moves can shift the page once more before the next paint.
    const frame = requestAnimationFrame(bring);
    return () => cancelAnimationFrame(frame);
  }, [open]);
  useEffect(() => () => pressed.current?.watch.disconnect(), []);
  return press;
}

/**
 * One review item, read top down as named blocks: what it does, why it is done this way and its evidence, numbered on
 * every item, then Needs you when the item asks, then Also on file, Comments and Threads. `pageOf` decides what each
 * block holds and which blocks the item has, and the outline names them. Each section ends with the dives the user
 * started from its words. The dive layer the page sits in gives a selection its buttons, and the chain layer inside it
 * draws the comments: a marker on the content's edge for each chain on a selection, the box and the cards.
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
  /** Asks for a chain to open on its item, or on the overview for one about the whole review, as the header's dropdown does. */
  onChain: (item: ItemId | null, n: ChainN) => void;
  onItem: (item: ItemId) => void;
  onShift: (shift: PageShift) => void;
  /** The rows of Also on file the user has open, on this item and every other. */
  openFolds: readonly FoldId[];
  onFold: (fold: FoldId, open: boolean) => void;
  /** The item's place in the order the user walks the items in, from 0. With In order on that is the reading order. */
  position: number;
}) {
  const c = item.content;
  const { base, tip } = review.review;
  const settled = review.review.settledAt !== null;
  const page = pageOf(item, settled);
  const chapter = review.chapters.find((ch) => ch.n === c.chapter);
  const open = item.threads.filter((t) => isOpen(t.phase.kind));
  const closed = item.threads.filter((t) => !isOpen(t.phase.kind));
  const changes = new Map(item.files.map((f) => [f.path, f.change]));
  const diffOn = (path: string) => viewer?.kind === "diff" && viewer.thread === null && viewer.path === path;
  const press = useKeepPressed(viewer !== null);
  // A dive's snippet names no control, so the one with the focus stands for it. It can name a file the item doesn't
  // cover, and then the diff steps through no item's files.
  const openDiff = (path: string, from?: HTMLElement) => {
    press(from ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null));
    onViewer(diffOn(path) ? null : { kind: "diff", path, thread: null, item: changes.has(path) ? item.id : null });
  };
  const openBranch: OpenBranchDiff = (path, thread) =>
    onViewer(viewer?.kind === "diff" && viewer.thread === thread && viewer.path === path ? null : { kind: "diff", path, thread, item: item.id });
  const openShot = (index: number, side: Side, from: HTMLElement) => {
    press(from);
    const shot = c.shots[index];
    const both = shot !== undefined && shot.before !== null && shot.after !== null;
    onViewer({ kind: "shot", item: item.id, index, side: both && viewer?.kind === "shot" ? viewer.side : side });
  };
  const status = STATUS[item.status];
  const written = item.revision.thread === null ? `Written ${ago(item.revision.at, now)}` : `Rewritten by thread ${item.revision.thread}, ${ago(item.revision.at, now)}`;
  const earlier = item.history.length === 0 ? null : `${item.history.length} earlier version${item.history.length === 1 ? "" : "s"}`;
  const chains = useRef<ChainHandle>(null);

  const foldBody = (id: FoldId): ReactNode => {
    switch (id) {
      case "risk":
        return c.cons.length > 0 && <Points items={c.cons} className="max-w-measure" />;
      case "weigh":
        return c.pros.length > 0 && <Points items={c.pros} className="max-w-measure" />;
      case "ruling":
        return (
          <>
            {c.quotes.map((q, i) => (
              <QuoteBlock key={i} quote={q} />
            ))}
            {c.notRuled.length > 0 && (
              <div className="grid min-w-0 gap-1.5">
                <p className="text-base font-medium">Decided without a ruling</p>
                <Points items={c.notRuled} className="max-w-measure" />
              </div>
            )}
          </>
        );
      case "history":
        return (
          <>
            {c.history !== null && (
              <p className="max-w-measure text-base/relaxed wrap-anywhere">
                <Prose text={c.history} />
              </p>
            )}
            {earlier !== null && <p className="text-xs text-fg-muted">{earlier}</p>}
          </>
        );
      case "arch":
        return c.arch !== null && <Architecture api={api} arch={c.arch} base={base} tip={tip} />;
      default:
        return id satisfies never;
    }
  };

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
      <ChainLayer ref={chains} api={api} review={review} item={item} act={act} tell={tell} refresh={refresh} showNotice={showNotice} asked={chainAsked} onAsked={onChainAsked} onShow={(n) => onChain(item.id, n)} onShowWhole={(n) => onChain(null, n)} onItem={onItem} onShift={onShift} gone={page.gone}>
        <div className="grid min-w-0 gap-8 @outline:grid-outline">
          <Outline entries={page.outline} />
          <div className="grid min-w-0 gap-4" data-item-blocks>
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
              <Callout tone="warning" heading="These words are behind the code" data-banner="behind">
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
                  <button
                    type="button"
                    onClick={() => onChain(on?.id ?? null, chain)}
                    className="rounded-sm text-left font-medium text-fg outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                    {...(on === null ? { "data-changed-for-review": "" } : { "data-changed-for-item": on.id })}
                  >
                    {on === null ? "the whole review" : plainProse(on.title)}
                  </button>
                </span>
              </p>
            ))}

            <header className="grid min-w-0 gap-2 pb-2" data-item-head>
              <p className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-fg-muted" data-item-place>
                <span className="min-w-0 wrap-anywhere">
                  Chapter {c.chapter}
                  {chapter === undefined ? "" : ` · ${plainProse(chapter.title)}`} · item {position + 1} of {review.items.length}
                </span>
                <Tag tone={item.status === "none" ? "plain" : status.tone} data-status={item.status}>
                  {STATUS_LABEL[item.status]}
                </Tag>
              </p>
              <div className="flex min-w-0 items-start gap-4">
                <div className="min-w-0 flex-1">
                  <PageHeader heading={<Prose text={c.title} />} />
                </div>
                <ItemTools api={api} review={review} item={item} showNotice={showNotice} onAllDiffs={onAllDiffs} />
              </div>
            </header>

            <PageSection heading={SECTION_HEADING.summary} n={1} {...sectionAttr("summary")}>
              <p className="max-w-measure text-what wrap-anywhere" data-item-summary>
                <Prose text={c.summary} />
              </p>
              <SectionDives section="summary" />
            </PageSection>

            <PageSection heading={SECTION_HEADING.why} n={2} {...sectionAttr("why")}>
              {page.why === null ? (
                <p className="text-base text-fg-muted" data-item-why data-no-why>
                  No reason was written for this item.
                </p>
              ) : (
                <p className="max-w-measure text-lg/relaxed wrap-anywhere" data-item-why>
                  <Prose text={page.why} />
                </p>
              )}
              <SectionDives section="why" />
            </PageSection>

            <Evidence
              api={api}
              review={review}
              evidence={page.evidence}
              shotViewing={(index) => (viewer?.kind === "shot" && viewer.item === item.id && viewer.index === index ? viewer.side : null)}
              onShot={openShot}
              diffOn={diffOn}
              onDiff={openDiff}
            />

            {page.needs !== null && (
              <PageSection heading={SECTION_HEADING.needs} tone="accent" icon={<MessageCircleQuestion aria-hidden className="size-4 shrink-0 text-accent" />} {...sectionAttr("needs")}>
                <ul className="grid min-w-0 gap-3 empty:hidden">
                  {page.needs.map((question, i) => (
                    <li key={i} className="flex min-w-0 items-start gap-3" data-question={i}>
                      <p className="max-w-measure min-w-0 flex-1 text-lg/relaxed font-medium wrap-anywhere">
                        <Prose text={question} />
                      </p>
                      <AnswerButton question={question} />
                    </li>
                  ))}
                </ul>
                <SectionDives section="needs" />
              </PageSection>
            )}

            <PageSection heading="Also on file" tone="quiet" meta="What the item holds that the page has not shown" data-on-file>
              {page.onFile.length > 0 && (
                <div className="grid min-w-0">
                  {page.onFile.map((fold) => (
                    <FoldRow key={fold.id} fold={fold} open={openFolds.includes(fold.id)} onOpen={(next) => onFold(fold.id, next)}>
                      {fold.empty ? (
                        <p className="text-base text-fg-muted" data-fold-empty>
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
              <div className={cn("grid min-w-0 gap-2", page.onFile.length > 0 && "border-t border-border pt-3")}>
                <div className="flex flex-wrap gap-1.5" data-item-tags>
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
              </div>
            </PageSection>

            <CommentsFoot item={item} shown={page.comments} />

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
          </div>
        </div>
      </ChainLayer>
    </DiveLayer>
  );
}
