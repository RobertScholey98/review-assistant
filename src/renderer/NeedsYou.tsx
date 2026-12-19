import { Check, CornerUpLeft, MessageCircleQuestion, TriangleAlert, X } from "lucide-react";
import { ItemChat } from "./chat/context";
import { useContext, useEffect, useImperativeHandle, useLayoutEffect, useReducer, useRef, useState, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import { STATUS_LABEL } from "../core/machines";
import { parseSectionId, sectionHeading, type ChainN, type ItemView, type ReviewView } from "../core/types";
import { plainProse } from "../core/voice";
import { draftKey } from "./chainPage";
import { commentDraftsOf } from "./chainDrafts";
import { outcome } from "./feedback/conversation";
import { QuestionBox, useOpenPrompt } from "./Chains";
import { SectionDives } from "./Dives";
import { chainsOnQuestion, dismissedLine, isDismissed, jumpTarget, needsChip, placeAt, placeOnJump, questionAnchor, questionsOf, questionStatus, scrollBackBy, setDismissed, type ReadingPlace, type Spot } from "./needsPage";
import { Prose } from "./page";
import { IN_FILE_ROWS, plainHeading, sectionAttr } from "./sections";
import { STATUS, Tag } from "./status";
import { OwnerWindow } from "./hooks/use-owner-window";
import { focused, windowOfNode } from "./panes/windows";

/** What the `Q` key reaches Needs you through: a jump to the first question no chain answers, true when the item asks one. */
export type NeedsHandle = { readonly jump: (question?: string) => boolean };

/** How far below the scroller's top the reading line sits, as the outline's line does, and the room a jump leaves over a question. */
const LINE = 16;
const ROOM = 12;
/** How long a question a jump lands on is ringed, as a dive that lands is (`landed-flash`). */
const FLASH_MS = 2400;

/** The elements of the page a reading place can be at, from a block down to one picture pair, file, excerpt or test. */
const ANCHORS = ["[data-item-head]", "[data-section]", "[data-on-file]", "[data-comments]", "[data-shot]", "[data-file]", "[data-excerpt]", "[data-test]"].join(", ");

/** A block's name as Back says it: the section's heading, or the block's own name. */
function blockLabel(el: Element, item: ItemView): string {
  if (el.matches("[data-item-head]")) return "the top";
  if (el.matches("[data-on-file]")) return "Also on file";
  if (el.matches("[data-comments]")) return "Comments";
  const id = parseSectionId(el.getAttribute("data-section") ?? "");
  return id === null ? "Threads" : plainHeading(id, item.content.sections, item.content.story);
}

/** The step an element of the page is, without its place: its selector, its name, and whether it scales. Null for one Back reads through. */
function anchorOf(el: Element, item: ItemView): { readonly sel: string; readonly label: string | null; readonly scales: boolean | null } | null {
  const attr = (name: string) => CSS.escape(el.getAttribute(name) ?? "");
  if (el.matches("[data-item-head], [data-on-file], [data-comments]")) return { sel: ["[data-item-head]", "[data-on-file]", "[data-comments]"].find((sel) => el.matches(sel)) ?? "", label: blockLabel(el, item), scales: el.matches("[data-item-head]") };
  if (el.matches("[data-section]")) {
    const id = parseSectionId(el.getAttribute("data-section") ?? "");
    // The holders of a file's excerpts or tests, and of their dives, are many under one id, so Back reads through them.
    if (id !== null && (IN_FILE_ROWS as readonly string[]).includes(id)) return null;
    // A section scales while it holds nothing Back can be at, and Threads never, since a thread's line grows with it.
    return { sel: `[data-section="${attr("data-section")}"]`, label: blockLabel(el, item), scales: id === null ? false : null };
  }
  if (el.matches("[data-shot]")) return { sel: `[data-shot="${attr("data-shot")}"]`, label: null, scales: true };
  // A file's row grows with the excerpts and tests it opens on, so it never scales.
  if (el.matches("[data-file]")) return { sel: `[data-file="${attr("data-file")}"]`, label: null, scales: false };
  if (el.matches("[data-excerpt]")) return { sel: "[data-excerpt]", label: null, scales: true };
  if (el.matches("[data-test]")) return { sel: `[data-test="${attr("data-test")}"]`, label: null, scales: true };
  return null;
}

/**
 * The places the page could be read at as it lies now, those laid out, each with the elements inside it, in page order.
 * Needs you is one, marked to skip, with nothing inside. `els` gives each spot's element, which Back tries first.
 */
function spotsOf(page: Element, item: ItemView): { readonly spots: Spot[]; readonly els: Map<Spot, HTMLElement> } {
  const els = new Map<Spot, HTMLElement>();
  const under = (el: Element, parent: Element): Spot[] =>
    [...el.children].flatMap((child): Spot[] => {
      if (!(child instanceof HTMLElement) || child.getClientRects().length === 0) return [];
      const anchor = child.matches(ANCHORS) ? anchorOf(child, item) : null;
      if (anchor === null) return under(child, parent);
      const box = child.getBoundingClientRect();
      const nth = [...parent.querySelectorAll(anchor.sel)].indexOf(child);
      const needs = child.matches('[data-section="needs"]');
      const inner = needs ? [] : under(child, child).toSorted((a, b) => a.top - b.top);
      const spot: Spot = { sel: anchor.sel, nth, label: anchor.label, scales: anchor.scales ?? inner.length === 0, top: box.top, height: box.height, inner, ...(needs ? { skip: true } : {}) };
      els.set(spot, child);
      return [spot];
    });
  return { spots: under(page, page).toSorted((a, b) => a.top - b.top), els };
}

const lineOf = (scroller: HTMLElement): number => scroller.getBoundingClientRect().top + LINE;
const motion = (): ScrollBehavior => (matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");

/**
 * Where the user left the page for the questions: the place, the element each step found then, the scroller, and what
 * had the focus. The scroller is kept since Needs you may be gone by Back, once the author took every question away.
 */
type Return = ReadingPlace & { readonly els: readonly (HTMLElement | null)[]; readonly scroller: HTMLElement; readonly focus: HTMLElement | null };

/** Finds each step of a place again, inside the one before, the element it found then first while it still stands there, up to the first that is gone. */
function findSteps(page: Element, back: Return): HTMLElement[] {
  const found: HTMLElement[] = [];
  let parent: Element = page;
  for (const [k, step] of back.steps.entries()) {
    const kept = back.els[k];
    const el = kept != null && kept.isConnected && parent.contains(kept) && kept.matches(step.sel) ? kept : (parent.querySelectorAll<HTMLElement>(step.sel)[step.nth] ?? null);
    if (el === null || el.getClientRects().length === 0) break;
    found.push(el);
    parent = el;
  }
  return found;
}

/** A question the page is about to take the user to once it draws it, and how it brings the question into view. */
type Going = { readonly i: number; readonly prompt?: string; readonly scroll: "top" | "nearest" };

/**
 * Needs you on an item's page: the card of the author's questions, with a box under each and the line that says what
 * the user's latest chain on it did, and the item controls in `bar`. The bar says where the item sits
 * and its status, and, while the item asks, Needs you with the author's count, which a press or `Q` turns into a jump to
 * the first question no chain answers, with the caret in its box. The jump keeps the place the user was reading, and
 * Back in the bar returns to it, however the panel has moved the page since. The x on the card dismisses it to one line
 * for this window's life, until a question changes, with Show to bring it back. It is drawn where the page puts Needs
 * you, and it is mounted with the item's page, so nothing it keeps outlives the item.
 */
export function NeedsYou({
  review,
  item,
  position,
  bar,
  needs,
  questionList,
  onChain,
  changes,
}: {
  review: ReviewView;
  item: ItemView;
  /** The item's place in the order the user walks the items in, from 0. */
  position: number;
  /** The element over the page scroller that holds the item bar, or null before it is drawn. */
  bar: HTMLElement | null;
  needs: Ref<NeedsHandle>;
  /** In the private workspace the writer opens the thread in Comments. */
  questionList?: React.RefObject<HTMLDivElement | null>;
  /** Opens a chain of this item, as a row of the dropdown does. */
  onChain: (n: ChainN) => void;
  /** Keep the comparison reachable when resuming below the evidence warning. */
  changes?: ReactNode;
}) {
  const reviewId = review.review.id;
  const settled = review.review.settledAt !== null;
  const c = item.content;
  const questions = questionsOf(item);
  const chat = useContext(ItemChat);
  const openPrompt = useOpenPrompt();
  const texts = questions.map((q) => q.text);
  const dismissed = !questionList && isDismissed(reviewId, item.id, texts);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [ret, setRet] = useState<Return | null>(null);
  // A place kept on another item is never this one's, and leaving the item lets it go, so coming back offers no Back.
  if (ret !== null && ret.item !== item.id) setRet(null);
  const back = ret !== null && ret.item === item.id ? ret : null;
  const going = useRef<(Going & { readonly item: string }) | null>(null);
  const focusShow = useRef(false);
  const legacyCard = useRef<HTMLElement | null>(null);
  const card = questionList ?? legacyCard;
  /** Where the last jump left the scroller, so a second Q with the page still there keeps the place Back holds. */
  const landed = useRef<number | null>(null);
  /** The question ringed now and the timer that takes its ring away, which a jump that comes sooner clears first. */
  const flash = useRef<{ readonly li: HTMLElement; readonly timer: number } | null>(null);
  const scrollerOf = () => card.current?.closest<HTMLElement>("[data-page-scroll]") ?? null;
  const unflash = () => {
    if (flash.current === null) return;
    clearTimeout(flash.current.timer);
    flash.current.li.classList.remove("landed-flash");
    flash.current = null;
  };
  useEffect(() => unflash, []);

  const goTo = (scroll: Going["scroll"], text?: string) => {
    const target = text === undefined ? jumpTarget(questions) : questions.find(q => q.text === text) ?? null;
    if (target === null) return false;
    if (!questionList) setDismissed(reviewId, item.id, null);
    going.current = { i: target.i, scroll, item: item.id, prompt: text };
    redraw();
    return true;
  };

  /**
   * Keeps where the user is reading before a jump: each fresh jump keeps the latest place, so Back follows a user who
   * read on elsewhere since the last. A jump from Needs you itself, or from where the last jump left the page, keeps
   * the place Back holds already, and makes none up.
   */
  const keepPlace = (scroller: HTMLElement) => {
    const still = back !== null && landed.current !== null && Math.abs(scroller.scrollTop - landed.current) < 2;
    const page = still ? null : scroller.querySelector(`[data-item-page="${CSS.escape(item.id)}"]`);
    const found = page == null ? null : placeFrom(scroller, page);
    const next = placeOnJump(back, found);
    if (next !== back) setRet(next);
  };
  const placeFrom = (scroller: HTMLElement, page: Element): Return | null => {
    const { spots, els } = spotsOf(page, item);
    const place = placeAt(item.id, spots, lineOf(scroller));
    if (place === null) return null;
    // The element each step found, by walking the same way down the spots the place took.
    const found: (HTMLElement | null)[] = [];
    let level: readonly Spot[] = spots;
    for (const step of place.steps) {
      const spot = level.find((s) => s.sel === step.sel && s.nth === step.nth);
      found.push(spot === undefined ? null : (els.get(spot) ?? null));
      level = spot?.inner ?? [];
    }
    const active = focused(scroller);
    const held = active instanceof HTMLElement && scroller.contains(active) && active.closest('[data-section="needs"]') === null ? active : null;
    return { ...place, els: found, scroller, focus: held };
  };

  const jump = (text?: string): boolean => {
    if (questions.length === 0) return false;
    const scroller = scrollerOf();
    if (scroller !== null) keepPlace(scroller);
    return goTo("top", text);
  };
  useImperativeHandle(needs, () => ({ jump }));

  const goBack = () => {
    if (back === null) return;
    const scroller = back.scroller;
    landed.current = null;
    setRet(null);
    const page = scroller.isConnected ? scroller.querySelector(`[data-item-page="${CSS.escape(item.id)}"]`) : null;
    if (page === null) return;
    const restore = () => {
      const now = findSteps(page, back).map((el) => el.getBoundingClientRect());
      const by = scrollBackBy(back, now, lineOf(scroller));
      if (by !== null && Math.abs(by) >= 1) scroller.scrollBy({ top: by, behavior: "instant" });
    };
    restore();
    // A picture that loads or a card that grows can move the page once more before the next paint.
    requestAnimationFrame(restore);
    const at = findSteps(page, back).at(-1) ?? null;
    const heading = at?.querySelector<HTMLElement>("[data-section-heading], [data-fold-toggle]") ?? at?.closest("section")?.querySelector<HTMLElement>("[data-section-heading]") ?? null;
    const focus = back.focus?.isConnected === true && scroller.contains(back.focus) ? back.focus : heading;
    (focus ?? bar?.querySelector<HTMLElement>("[data-needs-chip]"))?.focus({ preventScroll: true });
  };

  // The question a jump or Show goes to takes the caret, or the card's heading on a settled review, once it is drawn.
  useLayoutEffect(() => {
    const to = going.current;
    if (to !== null && to.item !== item.id) going.current = null;
    if (to !== null && to.item === item.id) {
      const section = card.current;
      const li = section?.querySelector<HTMLElement>(`[data-question="${to.i}"]`);
      const scroller = scrollerOf();
      if (section != null && li != null && scroller !== null) {
        going.current = null;
        (li.querySelector<HTMLElement>("[data-question-reply]") ?? li.querySelector<HTMLElement>("[data-opening-question], [data-chain-words], [data-question-show]") ?? section.querySelector<HTMLElement>("[data-section-heading]"))?.focus({ preventScroll: true });
        // The whole card when it fits in the view, so its heading and the x stay in sight, or else the question.
        const view = scroller.getBoundingClientRect();
        const block = questionList ? li.closest("[data-comments]") ?? li : section;
        const into = to.scroll === "top" && block.getBoundingClientRect().height + ROOM * 2 <= view.height ? block : li;
        const box = into.getBoundingClientRect();
        if (to.scroll === "top") {
          const top = Math.min(Math.max(0, box.top - view.top + scroller.scrollTop - ROOM), scroller.scrollHeight - scroller.clientHeight);
          landed.current = top;
          scroller.scrollTo({ top, behavior: motion() });
        } else if (box.top < view.top || box.bottom > view.bottom) li.scrollIntoView({ block: "nearest", behavior: motion() });
        unflash();
        li.classList.add("landed-flash");
        flash.current = { li, timer: window.setTimeout(unflash, FLASH_MS) };
        if (to.prompt && !questionList) openPrompt?.(to.prompt);
      }
    }
    if (focusShow.current) {
      focusShow.current = false;
      card.current?.querySelector<HTMLElement>("[data-needs-show]")?.focus({ preventScroll: true });
    }
  });

  const dismiss = () => {
    setDismissed(reviewId, item.id, texts);
    focusShow.current = true;
    redraw();
  };
  const leaveBox = () => card.current?.querySelector<HTMLElement>("[data-section-heading]")?.focus({ preventScroll: true });

  const status = STATUS[item.status];
  const olderSummary = review.privateRuntime && item.status === "approved" && item.freshness === "behind";
  const chapter = review.chapters.find((ch) => ch.n === c.chapter);
  const chapterName = chapter ? plainProse(chapter.title) : `Chapter ${c.chapter}`;
  const count = questions.length + (questions.length === 1 ? " question" : " questions");
  const chip = questionList && questions.length
    ? { text: count, label: "Go to " + count + " in Comments", replied: null }
    : needsChip(questions, dismissed);
  const itemBar = (
    <div role="region" aria-label="This item" className="@container flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-2" data-item-bar data-reading-place={review.privateRuntime || undefined}>
      <p className="contents" data-item-place>
        {!chat && <>
          <Hint label={chapterName} side="bottom" align="start">
            <Truncate className="text-xs font-semibold text-accent">{chapterName}</Truncate>
          </Hint>
          <span className="shrink-0 text-xs text-fg-muted">{`·  Item ${position + 1} of ${review.items.length}`}</span>
        </>}
        {item.status !== "none" && !(changes && item.status === "stale") && <Tag tone={olderSummary ? "warning" : status.tone} data-status={item.status}>
          {olderSummary ? "Approved · Earlier summary" : STATUS_LABEL[item.status]}
        </Tag>}
        {changes}
      </p>
      {back !== null && (
        <span className="ml-auto flex min-w-0 justify-end" data-return-place>
          <Hint label={`Back to ${back.label}`} side="top" align="end">
            <Button variant="ghost" onClick={goBack} className="min-w-0 shrink" data-item-back={back.steps[0]?.sel ?? ""}>
              <CornerUpLeft data-icon="inline-start" aria-hidden />
              <Truncate>{`Back to ${back.label}`}</Truncate>
            </Button>
          </Hint>
        </span>
      )}
      {chip !== null && (
        <Hint label={questionList ? "Go to the writer’s questions in Comments" : questions.length === 1 ? "Go to the question" : "Go to the questions"} shortcut="Q" side={chat ? "top" : "bottom"} align="end">
          <Button variant={chat ? "ghost" : "outline"} aria-label={chip.label} aria-keyshortcuts="Q" onClick={() => jump()} className={cn(back === null && "ml-auto")} data-edge={dismissed ? undefined : ""} data-needs-chip={dismissed ? "dismissed" : "open"}>
            <MessageCircleQuestion data-icon="inline-start" aria-hidden />
            {chip.text}
            {chip.replied !== null ? (
              <span className="flex items-center gap-1 font-normal text-fg-muted @max-sm:hidden" data-needs-replied>
                <Check aria-hidden className="size-3" />
                {chip.replied}
              </span>
            ) : (
              dismissed && <span className="font-normal text-fg-muted @max-sm:hidden">dismissed</span>
            )}
          </Button>
        </Hint>
      )}
    </div>
  );

  // The bar can stand in another window than the item's words, so what it opens goes by where the bar is.
  const placedBar = bar && createPortal(<OwnerWindow value={windowOfNode(bar)}>{itemBar}</OwnerWindow>, bar);
  if (questionList) return placedBar;

  let needsCard: ReactNode = null;
  if (c.open.length > 0 || item.dives.some((dive) => dive.section === "needs")) {
    const heading = sectionHeading("needs", c.sections);
    const icon = <MessageCircleQuestion aria-hidden className="size-4 shrink-0 text-accent" />;
    const drafts = commentDraftsOf(reviewId);
    if (dismissed) {
      const kept = texts.some((q) => (drafts.get(draftKey(questionAnchor(item.id, q))) ?? "").trim() !== "");
      needsCard = (
        <section ref={card} className="grid min-w-0 gap-3 rounded-lg px-5 py-3 accent-wash ring-1 ring-accent" {...sectionAttr("needs")} data-needs="dismissed">
          <div className="flex min-w-0 items-center gap-3" data-no-dive>
            {icon}
            <h2 className="shrink-0 rounded-sm text-base font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring" tabIndex={-1} data-section-heading>
              {heading}
            </h2>
            <Truncate className="flex-1 text-sm text-fg-muted" data-needs-line>
              {dismissedLine(questions)}
            </Truncate>
            {kept && <Tag data-needs-draft>Draft kept</Tag>}
            <Button variant="ghost" size="xs" aria-label={`Show ${heading}`} onClick={() => goTo("nearest")} data-needs-show>
              Show
            </Button>
          </div>
          <SectionDives section="needs" />
        </section>
      );
    } else {
      needsCard = (
        <section ref={card} className="grid min-w-0 gap-4 rounded-lg px-5 pt-4 pb-5 accent-wash ring-1 ring-accent" {...sectionAttr("needs")} data-needs="open">
          <div className="flex min-w-0 items-center gap-3 border-b border-accent pb-3">
            {icon}
            <h2 className="min-w-0 rounded-sm text-lg font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring" tabIndex={-1} data-section-heading>
              {heading}
            </h2>
            {questions.length > 1 && <span className="ml-auto shrink-0 text-xs text-fg-muted">{questions.length} questions</span>}
            {questions.length > 0 && (
              <Hint label="Dismiss. The question stays on the item, and nothing is sent." side="left">
                <Button variant="ghost" size="icon-xs" aria-label={`Dismiss ${heading}`} onClick={dismiss} className={cn(questions.length === 1 && "ml-auto")} data-needs-dismiss>
                  <X aria-hidden />
                </Button>
              </Hint>
            )}
          </div>
          <ul className="grid min-w-0 gap-4 empty:hidden">
            {questions.map((q) => {
              const asked = `${item.id}-question-${q.i}`;
              const chains = chainsOnQuestion(item, q.text);
              const line = q.latest === null ? null : questionStatus(q.latest, settled);
              const hasDraft = drafts.get(draftKey(questionAnchor(item.id, q.text)))?.trim();
              return (
                <li key={q.i} className="grid min-w-0 gap-2 rounded-md outline-offset-4" data-question={q.i} data-replied={q.latest === null ? undefined : chains.length}>
                  <p id={asked} className="max-w-measure min-w-0 text-lg/relaxed font-medium wrap-anywhere">
                    <Prose text={q.text} />
                  </p>
                  <div className="grid min-w-0 gap-2" data-no-dive>
                    {openPrompt ? <>
                      {!q.latest && !settled && <Button variant="outline" size="choice" className="w-fit" aria-haspopup="dialog"
                        data-question-show="new" aria-describedby={asked} onClick={() => openPrompt(q.text)}>
                        <MessageCircleQuestion aria-hidden />{hasDraft ? "Continue draft" : "Reply or ask for help"}
                      </Button>}
                      {chains.toReversed().map(chain =>
                        <Button key={chain.n} variant="outline" size="choice" className="max-w-full"
                          aria-haspopup="dialog" data-question-show={chain.n} onClick={() => onChain(chain.n)}>
                          <MessageCircleQuestion aria-hidden />{chain === q.latest ? "Open conversation" : "Earlier conversation"}
                          <Truncate className="text-xs text-fg-muted">{outcome(chain)}</Truncate>
                        </Button>
                      )}
                    </> : line !== null && q.latest !== null && (
                      <p className="flex min-w-0 items-start gap-1.5 text-xs text-fg-muted" data-question-status={q.latest.n} data-question-trouble={line.trouble || undefined}>
                        {line.trouble ? <TriangleAlert aria-hidden className="mt-0.5 size-3 shrink-0 text-warning" /> : <Check aria-hidden className="mt-0.5 size-3 shrink-0 text-accent" />}
                        <span className="min-w-0 wrap-anywhere">
                          <span className={cn(line.trouble && "text-warning")} data-question-line>
                            {line.text}
                          </span>
                          {" · "}
                          <button
                            type="button"
                            onClick={() => q.latest !== null && onChain(q.latest.n)}
                            className="rounded-sm font-medium text-fg outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                            data-question-show={q.latest.n}
                          >
                            Show comment {q.latest.n}
                          </button>
                        </span>
                      </p>
                    )}
                    {!settled && !openPrompt && <QuestionBox item={item.id} question={q.text} describedBy={asked} onLeave={leaveBox} />}
                  </div>
                </li>
              );
            })}
          </ul>
          <SectionDives section="needs" />
        </section>
      );
    }
  }

  return (
    <>
      {placedBar}
      {needsCard}
    </>
  );
}
