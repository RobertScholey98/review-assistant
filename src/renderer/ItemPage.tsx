import { withSuggestion } from "../core/adaptation/overlay";
import { ChevronRight, FileDiff, GitCommitHorizontal, Library, List } from "lucide-react";
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Count } from "@/components/ui/count";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { PageHeader } from "@/components/ui/page-header";
import { BlockedHint, Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import { isOpen } from "../core/machines";
import { sectionHeading, type ChainN, type FoldId, type ItemContent, type ItemId, type ItemView, type ReviewView, type UserAction, type StoredImage } from "../core/types";
import { plainProse } from "../core/voice";
import type { Api } from "./api";
import { commentDraftsOf } from "./chainDrafts";
import { aboutWhole, chainSection, draftKey, type PageShift } from "./chainPage";
import { ChainLayer, CommentsFoot, type ChainHandle } from "./Chains";
import { DiveLayer, SectionDives, type DiveHandle } from "./Dives";
import { LearnContext, LibraryButton, SourceLinks } from "./learning/Learning";
import { Evidence } from "./Evidence";
import { Passage, StoryBlocks, ReadingExtras } from "./document/Story";
import { excerptSources } from "./document/excerpt";
import { rationale } from "./document/content";
import { evidenceFiles } from "./document/coverage";
import { useReading } from "./readingState";
import type { Notice } from "./notice";
import type { ReviewMemory } from "./navigation/storage";
import { Explainers, Revision } from "./planning/Guide";
import { HistoryButton, HistoryDialog } from "./history/History";
import "./planning/evidence.css";
import "./chapter/reading.css";
import { AddedSections, Diagram, History, Ruling } from "./AddedSections";
import { NeedsYou, type NeedsHandle } from "./NeedsYou";
import { Points, Prose, Section } from "./page";
import { pageOf, sectionAttr, type Fold, type OutlineEntry } from "./sections";
import { DiveMark, Tag, type Tone } from "./status";
import { ClosedThreads, ThreadLine, type Act, type OpenBranchDiff } from "./Threads";
import { ago } from "./time";
import { VsCodeIcon } from "./VsCodeIcon";
import { sourceLink } from "./sourceLink";
import type { Side, ViewerState } from "./Viewer";

/** Why a tool on the item's header is off, or null when it is on. */
function editorBlock(review: ReviewView, item: ItemView): string | null {
  if (review.privateRuntime && review.review.settledAt !== null) return "Restore this review to open its files.";
  if (review.privateRuntime && review.tipCheckout === null) return `Open a checkout of ${review.review.tip} to use VS Code.`;
  if (review.review.settledAt !== null) return "This review is settled. Bring it back to open its files.";
  if (review.tipCheckout === null) return `No checkout has ${review.review.tip} out, so the tip's files aren't on disk to open.`;
  return item.files.length === 0 ? "This item names no files." : null;
}

/** The item's files in VS Code, and its diffs in the panel, a tab each. */
function EditorTool({ api, review, item, showNotice }: {
  api: Api; review: ReviewView; item: ItemView; showNotice: (notice: Notice) => void;
}) {
  const [opening, setOpening] = useState(false);
  const editorOff = editorBlock(review, item);
  const openEditor = async () => {
    setOpening(true);
    const r = await api.openEditor(review.review.id, item.id);
    setOpening(false);
    if (!r.ok) showNotice({ title: "Couldn't open VS Code", detail: r.error.message });
  };
  const editor = (
    <Button variant="ghost" size={review.privateRuntime ? "xs" : "icon"} aria-label="Open the item's files in VS Code" disabled={editorOff !== null || opening} onClick={() => void openEditor()} data-open-editor>
      <VsCodeIcon aria-hidden />{review.privateRuntime && "Open in VS Code"}
    </Button>
  );
  return editorOff !== null ? (
    <BlockedHint name="Open in VS Code" label={editorOff} side="bottom">{editor}</BlockedHint>
  ) : (
    <Hint label={`Open the item's ${item.files.length === 1 ? "file" : `${item.files.length} files`} in VS Code`} side="bottom">{editor}</Hint>
  );
}

function DiffTool({ review, item, onAllDiffs }: {
  review: ReviewView; item: ItemView; onAllDiffs: (from: HTMLElement) => void;
}) {
  const diffs = item.files.filter((f) => f.change !== null).length;
  const diffsOff = review.review.settledAt !== null ? "Restore this review to compare files." : diffs === 0 ? "No file changes are available for this item." : null;
  const all = (
    <Button variant="ghost" size="icon" aria-label="Open the item's diffs in the panel" disabled={diffsOff !== null} onClick={event => onAllDiffs(event.currentTarget)} data-open-diffs>
      <FileDiff aria-hidden />
    </Button>
  );
  return diffsOff !== null ? (
    <BlockedHint name="Open the diffs" label={diffsOff} side="bottom">{all}</BlockedHint>
  ) : (
    <Hint label={`Open the item's ${diffs === 1 ? "diff" : `${diffs} diffs`} in the panel, a tab each`} side="bottom">{all}</Hint>
  );
}

function CommitReason({ item }: { item: ItemView }) {
  const sha = item.content.whyCommit;
  if (!sha) return null;
  const source = item.reasonSource;
  if (source?.sha !== sha) return <details className="mt-1 text-sm text-fg-muted" data-no-dive data-reason-unavailable>
    <summary className="cursor-pointer">This commit couldn’t be verified in the current comparison.</summary>
    <bdi className="font-mono text-xs wrap-anywhere">{sha}</bdi>
  </details>;
  return <details className="mt-1 max-w-measure text-sm text-fg-muted" data-no-dive data-reason-commit={sha}>
    <summary className="w-fit cursor-pointer rounded-sm py-1 hover:underline focus-visible:outline-2 focus-visible:outline-ring">
      Commit message
    </summary>
    <blockquote className="my-1 grid gap-2 pl-4">
      <p className="text-fg whitespace-pre-wrap wrap-anywhere">{source.message || "Empty commit message"}</p>
      {source.truncated && <p>Only the start of this message is shown.</p>}
      <bdi className="font-mono text-xs wrap-anywhere">{sha}</bdi>
    </blockquote>
  </details>;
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
  return content.ruling === "attributed" ? [{ label: "Attributed to you without a quote", tone: "warning" }] : [];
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

function LibraryTool() {
  const tools = useContext(LearnContext);
  return tools && <Hint label="Learning library" side="bottom">
    <Button size="icon" variant="ghost" aria-label="Library" onClick={() => tools.open("library")} data-learn-library>
      <Library aria-hidden />
    </Button>
  </Hint>;
}

/** The current section follows the reading position, even in the portaled menu. */
function Outline({ entries, children, continuous }: { entries: readonly OutlineEntry[]; children?: ReactNode; continuous: boolean }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const nav = useRef<HTMLElement>(null);
  const [shown, show] = useState(false);
  const [here, setHere] = useState(0);
  const targets = entries.map((entry) => entry.target).join(",");
  const places = () => {
    const scroller = trigger.current?.closest<HTMLElement>("[data-page-scroll]") ?? null;
    const page = trigger.current?.closest<HTMLElement>("[data-item-page]") ?? null;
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
    if (children) show(false);
    else nav.current?.hidePopover();
    const top = block.getBoundingClientRect().top - at.scroller.getBoundingClientRect().top + at.scroller.scrollTop - OUTLINE_LINE;
    at.scroller.scrollTo({ top, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    const focus = block.querySelector<HTMLElement>("[data-section-heading], summary, [aria-pressed=true]") ?? block;
    if (focus === block) block.tabIndex = -1;
    focus.focus({ preventScroll: true });
  };
  const id = useId();
  const label = continuous ? "Item details and sections" : "Jump to a section";
  const body = (
    <>
      {children}
      <ul className="grid gap-0.5">
        {entries.map((entry, i) => (
          <li key={entry.target} className="grid">
            <button
              type="button"
              aria-current={here === i ? "location" : undefined}
              onClick={() => go(entry)}
              className="rounded-md px-3 py-1 text-left text-base text-fg-muted outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-ring aria-[current]:bg-selected aria-[current]:font-semibold aria-[current]:text-fg"
              data-outline-to={entry.target}
            >
              {entry.label}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
  if (children) return (
    <Popover open={shown} onOpenChange={show}>
      <Hint label="Item details and sections" side="top">
        <PopoverTrigger ref={trigger} render={<Button size="icon" variant="ghost" aria-label={label} data-item-outline />}>
          <List aria-hidden />
        </PopoverTrigger>
      </Hint>
      <PopoverContent size="md" align="end" initialFocus={() => nav.current?.querySelector<HTMLElement>("[aria-current=location]") ?? true} aria-label="Item details and sections" data-no-dive>
        <nav ref={nav} aria-label="On this item" data-outline onClick={event => {
          if (event.target instanceof Element && event.target.closest("[data-open-diffs], [data-learn-library]")) show(false);
        }}>{body}</nav>
      </PopoverContent>
    </Popover>
  );
  return <>
    <Hint label={label} side="top">
      <Button ref={trigger} size="icon" variant="ghost" aria-label={label} popoverTarget={id} data-item-outline><List aria-hidden /></Button>
    </Hint>
    <nav ref={nav} id={id} popover="auto" aria-label="On this item" className="m-auto max-h-thumb max-w-sm overflow-y-auto overscroll-contain rounded-lg border border-border bg-card p-3 text-fg" data-no-dive data-outline>
      {body}
    </nav>
  </>;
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
 * An item starts with its purpose and any distinct rationale. Evidence, questions, optional sections, Comments and
 * Threads. `pageOf` decides what each block holds and which blocks the item has, and the outline names them. Each
 * section ends with the dives the user started from its words. The dive layer the page sits in gives a selection its
 * buttons, and the chain layer inside it draws the comments: a marker on the content's edge for each chain on a
 * selection, the box and the cards.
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
  bar,
  needs,
  memory,
  demo,
  onTests,
  chatControls,
  continuous = false,
  active = true,
  decisionReady,
}: {
  continuous?: boolean;
  active?: boolean;
  decisionReady: boolean;
  memory?: ReviewMemory;
  /** The host resolves routes against its running checkout and owns the live revision warning. */
  demo?: ReactNode;
  onTests?: () => void;
  chatControls?: ReactNode;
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
  onViewer: (state: ViewerState | null, from?: HTMLElement) => void;
  /** Opens a tab in the panel for each of the item's files the review's diff changes, in place of the tabs it had. */
  onAllDiffs: (from: HTMLElement) => void;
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
  /** The element over the page scroller the item bar is drawn in, or null before it is. */
  bar: HTMLElement | null;
  /** What the `Q` key reaches Needs you through. */
  needs: Ref<NeedsHandle>;
}) {
  const c = item.content;
  const suggestion = review.adaptation?.suggestions.find(x => x.item === item.id);
  const alternative = suggestion ? withSuggestion(c, item.revision.n, suggestion) : null;
  const [showing, showWording] = useState<string | null>(null);
  const version = suggestion && item.id + ":" + suggestion.at;
  const adjusted = !!alternative && showing === version;
  const wording = adjusted ? alternative : c;
  const host = { api, item, review, showNotice, tell, refresh };
  const { base, tip } = review.review;
  const settled = review.review.settledAt !== null;
  const page = useMemo(() => pageOf(item, settled), [item, settled]);
  const anchored = (id: string) => item.dives.some((d) => d.section === id) || item.chains.some((chain) => !aboutWhole(chain.anchor) && chainSection(chain.anchor) === id);
  const why = rationale(c.whySource);
  const hasWhy = (!!page.why && page.why !== c.summary) || anchored("why");
  const summarySource = !hasWhy && page.why ? why.source : undefined;
  const hasEvidence = review.privateRuntime || page.evidence.parts.length > 0 || !!c.noEvidence || ["evidence", "files", "tests", "excerpts"].some(anchored);
  const missingEvidence = review.privateRuntime ? "No example, test or manual check was supplied for this item." : null;
  const evidence = page.evidence.none && !c.noEvidence && (review.privateRuntime || page.evidence.files.length)
    ? { ...page.evidence, none: missingEvidence } : page.evidence;
  const tags = rulingTags(c);
  const compact = review.privateRuntime && item.files.length <= 1;
  const showProvenance = !continuous && !review.privateRuntime;
  const context = showProvenance || !!page.onFile.length || !!tags.length;
  const discussion = !!(page.gone.length || page.goneDives.length || item.chains.length);
  const draft = commentDraftsOf(review.review.id).has(draftKey({ kind: "item", item: item.id }));
  const comments = page.comments && (!continuous || active || discussion || draft);
  const outline = page.outline.filter(({ target }) => {
    if (target === "[data-on-file]") return context;
    if (target === "[data-comments]") return comments;
    if (target === '[data-section="why"]') return hasWhy;
    if (target === '[data-section="evidence"]') return hasEvidence;
    return true;
  });
  // Keep the question next to the explanation, including in keyboard and outline order.
  const questionFirst = review.privateRuntime && page.needs !== null;
  if (questionFirst && hasEvidence) {
    const question = outline.findIndex(e => e.target === '[data-section="needs"]');
    const evidence = outline.findIndex(e => e.target === '[data-section="evidence"]');
    if (question > evidence && evidence >= 0) outline.splice(evidence, 0, ...outline.splice(question, 1));
  }
  const open = item.threads.filter((t) => isOpen(t.phase.kind));
  const closed = item.threads.filter((t) => !isOpen(t.phase.kind));
  const changes = new Map(item.files.map((f) => [f.path, f.change]));
  const behind = item.freshness === "behind";
  const stale = item.approval.state === "stale";
  const { ready, decisions } = useReading();
  const evidenceReview = useMemo(() => review.privateRuntime && ready
    ? { ...review, files: evidenceFiles(review.files, decisions) } : review, [review, ready, decisions]);
  const linked = behind ? evidenceReview.files.filter(f => f.items.includes(item.id)) : [];
  const codeApproved = review.git.kind === "ok" && linked.length > 0 && linked.every(f => f.coverage?.approved);
  const scope = stale ? item.sinceApproval : undefined;
  const affected = scope?.files[0];
  const check = stale ? review.items.find(i => i.id === item.id)?.reviewCheck : undefined;
  const [comparing, setComparing] = useState<{ key: string; path: string } | null>(null);
  const comparisonKey = scope && affected ? JSON.stringify([item.id, scope.since]) : null;
  const compareFile = (path: string) => {
    if (comparisonKey) setComparing({ key: comparisonKey, path });
  };
  const sharedRevision = !!review.privateRuntime && !continuous && behind && !!affected &&
    evidence.files.filter(row => row.excerpts.length).length > 1;
  const compare = scope && affected ? <>
    <Hint label="Compare with your last approval of this item" side="top">
      <Button size="xs" variant="outline" data-status="stale" data-compare-item
        onClick={() => compareFile(affected.path)}>
        <FileDiff aria-hidden className="text-warning" />{scope.files.length === 1 ? "Changes since approval" : "Compare " + scope.files.length + " changed files"}
      </Button>
    </Hint>
    {scope.files.length > 1 && <span className="flex min-w-0 items-center gap-1" data-changed-files>
      {scope.files.slice(0, 2).map(({ path, change }) => (
        <Hint key={path} label={"Compare " + change.path + " since approval"} side="top">
          <Button size="xs" variant="ghost" className="min-w-0 shrink" aria-label={"Compare " + change.path + " since approval"}
            data-compare-file={path} onClick={() => compareFile(path)}>
            <Truncate className="font-mono text-accent">{change.path.slice(change.path.lastIndexOf("/") + 1)}</Truncate>
          </Button>
        </Hint>
      ))}
      {scope.files.length > 2 && <span className="text-xs text-fg-muted">+{scope.files.length - 2}</span>}
    </span>}
    {sharedRevision && <span className="basis-full text-xs text-fg-muted" data-earlier-revision>
      Examples from an earlier revision · Line links open current code
    </span>}
  </> : null;
  const questions = <NeedsYou review={review} item={item} position={position} bar={bar} needs={needs}
    onChain={(n) => onChain(item.id, n)} changes={review.privateRuntime ? compare : null} />;
  const leadFile = (affected && review.files.find(f => f.path === affected.change.path)?.path)
    ?? review.files.find((f) => changes.get(f.path) && f.coverage?.changed)?.path
    ?? (page.evidence.open && changes.get(page.evidence.open) ? page.evidence.open : page.evidence.files.find((file) => file.change)?.path);
  const diffOn = (path: string) => viewer?.kind === "diff" && viewer.thread === null && viewer.path === path;
  const press = useKeepPressed(viewer !== null);
  const links = excerptSources(c.excerpts, item.locations, review.git.kind === "ok" ? review.git.tipSha : null,
    (path, from, line, revision) => {
      press(from);
      onViewer(sourceLink(changes.get(path)?.path ?? path, changes.get(path) ? item.id : null, line, revision), from);
    });
  // A dive's snippet names no control, so the one with the focus stands for it. It can name a file the item doesn't
  // cover, and then the diff steps through no item's files.
  const openDiff = (path: string, from?: HTMLElement) => {
    press(from ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null));
    onViewer(diffOn(path) ? null : { kind: "diff", path, thread: null, item: changes.has(path) ? item.id : null }, from);
  };
  const openBranch: OpenBranchDiff = (path, thread) =>
    onViewer(viewer?.kind === "diff" && viewer.thread === thread && viewer.path === path ? null : { kind: "diff", path, thread, item: item.id });
  const openShot = (index: number, side: Side, from: HTMLElement) => {
    press(from);
    const shot = c.shots[index];
    const both = shot !== undefined && shot.before !== null && shot.after !== null;
    onViewer({ kind: "shot", item: item.id, index, side: both && viewer?.kind === "shot" ? viewer.side : side }, from);
  };
  const written = item.revision.thread === null || review.privateRuntime
    ? `${item.history.length ? "Updated" : "Written"} ${ago(item.revision.at, now)}`
    : `Rewritten by thread ${item.revision.thread}, ${ago(item.revision.at, now)}`;
  const earlier = item.history.length === 0 ? null : `${item.history.length} earlier version${item.history.length === 1 ? "" : "s"}`;
  const chains = useRef<ChainHandle>(null);
  const provenance = (<p className="text-xs text-fg-muted wrap-anywhere" data-item-written>
    {written}
    {item.revision.note !== null && item.revision.thread !== null ? ` · ${plainProse(item.revision.note)}` : ""}
    {earlier === null ? "" : ` · ${earlier}`}
  </p>);
  const editor = <EditorTool api={api} review={review} item={item} showNotice={showNotice} />;
  const head = useRef<HTMLElement>(null);
  const tools = <span className="flex shrink-0 items-center gap-1" data-item-tools>
    {(continuous || !review.privateRuntime) && editor}
    <DiffTool review={review} item={item} onAllDiffs={from => onAllDiffs(continuous
      ? head.current?.querySelector<HTMLElement>("[data-item-outline]") ?? from : from)} />
  </span>;
  const flagged = review.guide?.attentionItems?.includes(item.id);
  const concern = c.story?.blocks?.some(b => b.kind === "concern");
  const sharedWarning = (review.guide?.attentionItems?.length ?? 0) > 1;

  const foldBody = (id: FoldId): ReactNode => {
    switch (id) {
      case "risk":
        return page.costs.onFile.length > 0 && <Points items={page.costs.onFile.map((i) => c.cons[i] ?? "")} />;
      case "weigh":
        return c.pros.length > 0 && <Points items={c.pros} />;
      case "ruling":
        return <Ruling content={c} />;
      case "history":
        return <History item={item} />;
      case "arch":
        return c.arch !== null && <Diagram api={api} arch={c.arch} base={base} tip={tip} />;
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
      diveFolds={page.onFile.filter((fold) => fold.dives).map((fold) => fold.id)}
      onComment={(from) => chains.current?.comment(from)}
    >
      <ChainLayer ref={chains} api={api} review={review} item={item} act={act} tell={tell} refresh={refresh} showNotice={showNotice} asked={chainAsked} onAsked={onChainAsked} onShow={(n) => onChain(item.id, n)} onShowWhole={(n) => onChain(null, n)} onItem={onItem} onShift={onShift} gone={page.gone}>
        {scope && affected && comparing?.key === comparisonKey && <HistoryDialog path={comparing.path} scope={scope} api={api}
          review={review.review.id} onClose={() => setComparing(null)} onSaved={refresh} onChain={n => {
            const anchor = review.itemChains.find(c => c.n === n)?.anchor;
            onChain(anchor && anchor.kind !== "review" ? anchor.item : null, n);
          }} onReview={decisionReady && check?.tip === scope.head
            ? () => void act({ kind: "approve", item: item.id }) : undefined} />}
        <div className="grid min-w-0">
          <div className="grid min-w-0 gap-5" data-item-blocks data-earlier-wording={behind || undefined} data-quiet-comments={review.privateRuntime && !discussion || undefined}>
            <header ref={head} className="grid min-w-0 gap-2" data-item-head data-reading-head={review.privateRuntime || undefined}>
              <div className="flex min-w-0 items-start gap-4">
                {continuous && <span className="text-sm font-medium tabular-nums" data-chapter-number data-no-dive>{position + 1}</span>}
                <div className="min-w-0 flex-1">
                  <PageHeader heading={<Prose text={c.title} />} />
                </div>
                <div className="flex shrink-0 items-center text-fg-muted" data-no-dive>
                  <Outline entries={outline} continuous={continuous}>
                    {(continuous || review.privateRuntime) && <div className="mb-2 grid gap-2 border-b border-border pb-2">
                      {provenance}
                      <div className="flex flex-wrap items-center gap-2">
                        {continuous ? <>{tools}<LibraryButton /></> : editor}
                        {(compact || continuous) && <Revision review={review} />}
                      </div>
                    </div>}
                  </Outline>
                  {!continuous && compact && <LibraryTool />}
                  {!continuous && tools}
                </div>
              </div>
            </header>

            <section className="min-w-0" {...sectionAttr("summary")} data-why-source={summarySource}>
              <h2 className={summarySource || behind ? "mb-1 text-sm font-medium text-fg-muted" : "sr-only"} tabIndex={-1} data-section-heading>
                {behind && <span data-no-dive className="text-warning">Earlier explanation{summarySource && " · "}</span>}
                {summarySource ? why.label : !behind && sectionHeading("summary", c.sections)}
              </h2>
              {alternative && version && <div data-no-dive data-suggested-wording className="mb-2 flex flex-wrap items-center gap-2 text-sm text-fg-muted">
                <span className="mr-auto font-medium">{adjusted ? "Suggested wording" : "Original wording"}</span>
                <Button size="xs" variant="outline" aria-pressed={adjusted} onClick={() => showWording(adjusted ? null : version)}>
                  {adjusted ? "Show original" : "Try suggested wording"}
                </Button>
                <Button size="xs" variant="ghost" aria-label="Dismiss suggested wording" onClick={async () => {
                  const result = await api.dismissAdaptation?.(review.review.id, item.id);
                  if (result?.ok) { showWording(null); refresh(); }
                }}>Dismiss</Button>
              </div>}
              <p className="text-what wrap-anywhere" data-item-summary>
                <Passage text={wording.summary} story={c.story} />
              </p>
              {summarySource === "commit" && <CommitReason item={item} />}

              {flagged && !concern && review.guide?.attention && (
                sharedWarning ? <details className="mt-2 text-base wrap-anywhere" data-no-dive>
                  <summary className="w-fit cursor-pointer rounded-sm py-1 text-sm font-medium text-warning hover:underline">Worth checking across this review</summary>
                  <p className="pl-5"><Prose text={review.guide.attention} /></p>
                </details> : <p className="mt-2 text-base wrap-anywhere" data-no-dive>
                  <span className="font-medium text-warning">Worth checking · </span>
                  <Prose text={review.guide.attention} />
                </p>
              )}
              <SectionDives section="summary" />
              <SourceLinks />
            </section>

            {(stale || behind) && (
              <Callout
                tone="warning"
                heading={scope && affected ? <span data-since-approval={scope.since}>
                  {scope.files.length === 1 ? "1 file changed" : scope.files.length + " files changed"} since your approval
                </span> : stale ? "Changed since your approval" : review.privateRuntime ? "Summary out of date" : "The code has changed"}
                data-banner={stale ? "stale" : "behind"}
                actions={
                  <>
                    {scope && affected && <Button size="xs" variant="accent" data-file-history onClick={() => compareFile(affected.path)}>
                      <FileDiff aria-hidden />Changes since approval
                    </Button>}
                    {leadFile && (
                      <Button onClick={(e) => {
                        press(e.currentTarget);
                        onViewer({ kind: "diff", path: leadFile, thread: null, item: changes.has(leadFile) ? item.id : null }, e.currentTarget);
                      }} data-live-file={leadFile}>Open current file</Button>
                    )}
                    {stale && !scope && leadFile && <HistoryButton label="File history" path={leadFile} api={api}
                      review={review.review.id} onSaved={refresh} />}
                    {stale && !review.privateRuntime && <Button variant="ghost" size="xs" disabled={!decisionReady} onClick={() => void act({ kind: "approve", item: item.id })} data-approve-again>
                      Approve again
                    </Button>}
                  </>
                }
              >
                {scope && (!affected || scope.baseChanged || scope.introduced.length > 0 || scope.excluded.length > 0) &&
                <div className="grid gap-1 wrap-anywhere">
                  {scope.unavailable ? <p>Git couldn’t read the revision you approved. Check the current files before deciding.</p>
                    : !affected && <details>
                      <summary className="cursor-pointer">The original files haven’t changed since approval.</summary>
                      <bdi className="font-mono text-xs">{scope.since}</bdi>
                    </details>}
                  {scope.baseChanged && <p>The comparison base also changed. Check the current comparison before deciding.</p>}
                  {!!(scope.introduced.length || scope.excluded.length) && <details>
                    <summary className="cursor-pointer">This item now covers different files</summary>
                    {scope.introduced.map(path => <p key={path}>Now included · <bdi className="font-mono">{path}</bdi></p>)}
                    {scope.excluded.map(path => <p key={path}>Previously included · <bdi className="font-mono">{path}</bdi></p>)}
                  </details>}
                </div>}
                <p className="wrap-anywhere" data-banner={stale && behind ? "behind" : undefined}>
                  {behind && codeApproved ? "The current files are approved. This explanation describes the code before it changed."
                    : behind ? "The code changed after this explanation was written. Check the current files against it."
                    : "Check the current evidence before approving again."}
                </p>
              </Callout>
            )}
            {item.freshness === "pending" && (
              <Callout tone="info" heading="These changes are on a separate branch" data-banner="pending">
                <p>
                  The comparison below shows {tip}, which does not include these changes yet.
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

            {hasWhy && (
              <section className="grid min-w-0 gap-1" {...sectionAttr("why")} data-why-source={why.source}>
                <h2 tabIndex={-1} data-section-heading className="flex items-center gap-1.5 rounded-sm text-sm font-semibold text-fg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  {why.source === "commit" && <GitCommitHorizontal className="size-4" aria-hidden />}
                  {why.label}

                </h2>
                {page.why && <p className="text-lg/relaxed wrap-anywhere" data-item-why><Passage text={page.why} story={c.story} /></p>}
                {why.source === "commit" && <CommitReason item={item} />}
                {!page.why && <p data-no-dive data-no-why className="text-sm text-fg-muted">No rationale in this version.</p>}
                <SectionDives section="why" />
              </section>
            )}

            <StoryBlocks wording={wording.story} key={item.revision.n} host={host} links={links} memory={memory} />
            {questionFirst && questions}
            <div className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-2 empty:hidden">
              <Explainers key={item.id} review={review} item={item.id} memory={memory} onItem={onItem}
                onFile={(path) => onViewer(sourceLink(path, changes.get(path) ? item.id : null))} />
              {demo && <div className="min-w-0" data-no-dive data-item-route={c.route}>{demo}</div>}
            </div>

            {hasEvidence && (
              <div className="grid min-w-0 gap-2" data-document-evidence>
                <Evidence
                  api={api}
                  review={evidenceReview}
                  memory={memory}
                  item={item.id}
                  inlineExcerpts={c.story?.blocks?.some(block => block.kind === 'excerpt')}
                  introductoryText={anchored("excerpts") ? [] : [c.title, c.summary]}
                  decisionToken={item.decisionToken}
                  continuous={continuous}
                  earlier={behind}
                  sharedRevision={sharedRevision}
                  changedFiles={review.privateRuntime ? scope?.files : undefined}
                  revision={<>
                    {review.privateRuntime && item.freshness === "unknown" && <span>Item revision unknown</span>}
                    {!continuous && !review.privateRuntime && <Revision review={review} />}
                  </>}
                  links={links}
                  evidence={evidence}
                  shotViewing={(index) => (viewer?.kind === "shot" && viewer.item === item.id && viewer.index === index ? viewer.side : null)}
                  onShot={openShot}
                  diffOn={diffOn}
                  onDiff={openDiff}
                />
              </div>
            )}

            {!questionFirst && questions}

            <AddedSections added={page.added} at={{ api, item, base, tip, costs: page.costs.shown }} />

            {context && <section className="grid min-w-0 gap-3" data-on-file>
              <h2 tabIndex={-1} data-section-heading className={page.onFile.length > (review.privateRuntime ? 1 : 0) ? "text-sm font-medium text-fg-muted" : "sr-only"}>Further context</h2>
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
                      {fold.dives && <SectionDives section={fold.id} />}
                    </FoldRow>
                  ))}
                </div>
              )}
              {(showProvenance || tags.length > 0) && <div className={cn("grid min-w-0 gap-2", page.onFile.length > 0 && "border-t border-border pt-3")}>
                {tags.length > 0 && <div className="flex flex-wrap gap-1.5" data-item-tags>
                  {tags.map((t) => (
                    <Tag key={t.label} tone={t.tone}>
                      {t.label}
                    </Tag>
                  ))}
                </div>}
                {showProvenance && <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  {provenance}
                  <LibraryButton />
                </div>}
              </div>}
            </section>}

            <ReadingExtras key={item.id} host={host} onTests={onTests} open={links.open}
              tools={!continuous && review.privateRuntime && !compact ? <>
                <Revision review={review} />
                <LibraryButton />
              </> : null} />
            {chatControls}
            <CommentsFoot item={item} shown={comments} goneDives={page.goneDives} />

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
