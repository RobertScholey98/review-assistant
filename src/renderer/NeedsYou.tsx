import { Check, CornerUpLeft, MessageCircleQuestion, X } from "lucide-react";
import { useImperativeHandle, useLayoutEffect, useReducer, useRef, useState, type ReactNode, type Ref } from "react";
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
import { QuestionBox } from "./Chains";
import { SectionDives } from "./Dives";
import { chainsOnQuestion, dismissedLine, isDismissed, jumpTarget, needsChip, placeAt, questionAnchor, questionsOf, questionStatus, scrollBackBy, setDismissed, type Block, type ReadingPlace } from "./needsPage";
import { Prose } from "./page";
import { plainHeading, sectionAttr } from "./sections";
import { STATUS, Tag } from "./status";

/** What the `Q` key reaches Needs you through: a jump to the first question no chain answers, true when the item asks one. */
export type NeedsHandle = { readonly jump: () => boolean };

/** How far below the scroller's top the reading line sits, as the outline's line does, and the room a jump leaves over a question. */
const LINE = 16;
const ROOM = 12;
/** How long a question a jump lands on is ringed, as a dive that lands is (`landed-flash`). */
const FLASH_MS = 2400;

/** The blocks a reading place can name: the head, every section, Also on file and Comments. */
const BLOCKS = ["[data-item-head]", "[data-section]", "[data-on-file]", "[data-comments]"] as const;

/** A block's name as Back says it: the section's heading, or the block's own name. */
function blockLabel(el: Element, item: ItemView): string {
  if (el.matches("[data-item-head]")) return "the top";
  if (el.matches("[data-on-file]")) return "Also on file";
  if (el.matches("[data-comments]")) return "Comments";
  const id = parseSectionId(el.getAttribute("data-section") ?? "");
  return id === null ? "Threads" : plainHeading(id, item.content.sections);
}

/** The blocks of the page as they lie now, those laid out, each with which match of its selector it is. */
function blocksOf(scroller: HTMLElement, item: ItemView): Block[] {
  const page = scroller.querySelector("[data-item-page]");
  if (page === null) return [];
  return BLOCKS.flatMap((target) =>
    [...page.querySelectorAll(target)].flatMap((el, nth) => {
      const box = el.getBoundingClientRect();
      return box.height === 0 || el.closest('[data-section="needs"]') !== null ? [] : [{ target, nth, label: blockLabel(el, item), top: box.top, height: box.height }];
    }),
  );
}

const lineOf = (scroller: HTMLElement): number => scroller.getBoundingClientRect().top + LINE;
const motion = (): ScrollBehavior => (matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");

/** Where the user left the page for the questions, and what had the focus then. */
type Return = ReadingPlace & { readonly focus: HTMLElement | null };

/** A question the page is about to take the user to once it draws it, and how it brings the question into view. */
type Going = { readonly i: number; readonly scroll: "top" | "nearest" };

/**
 * Needs you on an item's page: the card of the author's questions, with a box under each and the line that says what
 * the user's latest chain on it did, and the item bar over the page, which `bar` holds. The bar says where the item sits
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
  onChain,
}: {
  review: ReviewView;
  item: ItemView;
  /** The item's place in the order the user walks the items in, from 0. */
  position: number;
  /** The element over the page scroller that holds the item bar, or null before it is drawn. */
  bar: HTMLElement | null;
  needs: Ref<NeedsHandle>;
  /** Opens a chain of this item, as a row of the dropdown does. */
  onChain: (n: ChainN) => void;
}) {
  const reviewId = review.review.id;
  const settled = review.review.settledAt !== null;
  const c = item.content;
  const questions = questionsOf(item);
  const texts = questions.map((q) => q.text);
  const dismissed = isDismissed(reviewId, item.id, texts);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [ret, setRet] = useState<Return | null>(null);
  // A place kept on another item is never this one's, and leaving the item lets it go, so coming back offers no Back.
  if (ret !== null && ret.item !== item.id) setRet(null);
  const back = ret !== null && ret.item === item.id ? ret : null;
  const going = useRef<(Going & { readonly item: string }) | null>(null);
  const focusShow = useRef(false);
  const card = useRef<HTMLElement | null>(null);
  const scrollerOf = () => card.current?.closest<HTMLElement>("[data-page-scroll]") ?? null;

  const goTo = (scroll: Going["scroll"]) => {
    const target = jumpTarget(questions);
    if (target === null) return false;
    setDismissed(reviewId, item.id, null);
    going.current = { i: target.i, scroll, item: item.id };
    redraw();
    return true;
  };

  const jump = (): boolean => {
    if (questions.length === 0) return false;
    const scroller = scrollerOf();
    if (back === null && scroller !== null) {
      const place = placeAt(item.id, blocksOf(scroller, item), lineOf(scroller));
      const held = document.activeElement instanceof HTMLElement && scroller.contains(document.activeElement) && document.activeElement.closest('[data-section="needs"]') === null ? document.activeElement : null;
      if (place !== null) setRet({ ...place, focus: held });
    }
    return goTo("top");
  };
  useImperativeHandle(needs, () => ({ jump }));

  const goBack = () => {
    const scroller = scrollerOf();
    if (back === null || scroller === null) return;
    const find = () => scroller.querySelector("[data-item-page]")?.querySelectorAll<HTMLElement>(back.target)[back.nth] ?? null;
    const restore = () => {
      const block = find();
      if (block === null) return;
      const box = block.getBoundingClientRect();
      const by = scrollBackBy(back, box.top, box.height, lineOf(scroller));
      if (Math.abs(by) >= 1) scroller.scrollBy({ top: by, behavior: "instant" });
    };
    restore();
    // A picture that loads or a card that grows can move the page once more before the next paint.
    requestAnimationFrame(restore);
    const block = find();
    const focus = back.focus?.isConnected === true && scroller.contains(back.focus) ? back.focus : (block?.querySelector<HTMLElement>("[data-section-heading]") ?? block?.closest("section")?.querySelector<HTMLElement>("[data-section-heading]") ?? null);
    (focus ?? bar?.querySelector<HTMLElement>("[data-needs-chip]"))?.focus({ preventScroll: true });
    setRet(null);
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
        (li.querySelector<HTMLElement>("[data-chain-words]") ?? section.querySelector<HTMLElement>("[data-section-heading]"))?.focus({ preventScroll: true });
        // The whole card when it fits in the view, so its heading and the x stay in sight, or else the question.
        const view = scroller.getBoundingClientRect();
        const into = to.scroll === "top" && section.getBoundingClientRect().height + ROOM * 2 <= view.height ? section : li;
        const box = into.getBoundingClientRect();
        if (to.scroll === "top") scroller.scrollTo({ top: Math.max(0, box.top - view.top + scroller.scrollTop - ROOM), behavior: motion() });
        else if (box.top < view.top || box.bottom > view.bottom) li.scrollIntoView({ block: "nearest", behavior: motion() });
        li.classList.add("landed-flash");
        setTimeout(() => li.classList.remove("landed-flash"), FLASH_MS);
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
  const chapter = review.chapters.find((ch) => ch.n === c.chapter);
  const chip = needsChip(questions, dismissed);
  const itemBar = (
    <div role="region" aria-label="This item" className="@container flex min-w-0 items-center gap-2 py-2" data-item-bar>
      {/* The place line's parts sit in the bar's own row. The place and Back give way as the bar narrows, and the status tag
          and Needs you always show whole. */}
      <p className="contents" data-item-place>
        <Truncate className="text-xs text-fg-muted @max-md:sr-only">{`Chapter ${c.chapter}${chapter === undefined ? "" : ` · ${plainProse(chapter.title)}`} · item ${position + 1} of ${review.items.length}`}</Truncate>
        <Tag tone={item.status === "none" ? "plain" : status.tone} data-status={item.status}>
          {STATUS_LABEL[item.status]}
        </Tag>
      </p>
      {back !== null && (
        <Hint label="Back to where you were reading" side="bottom" align="end">
          <Button variant="ghost" onClick={goBack} className="ml-auto min-w-0 shrink" data-item-back={back.target}>
            <CornerUpLeft data-icon="inline-start" aria-hidden />
            <Truncate>{`Back to ${back.label}`}</Truncate>
          </Button>
        </Hint>
      )}
      {chip !== null && (
        <Hint label={questions.length === 1 ? "Go to the question" : "Go to the questions"} shortcut="Q" side="bottom" align="end">
          <Button variant="outline" aria-label={chip.label} aria-keyshortcuts="Q" onClick={() => jump()} className={cn(back === null && "ml-auto")} data-edge={dismissed ? undefined : ""} data-needs-chip={dismissed ? "dismissed" : "open"}>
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

  let needsCard: ReactNode = null;
  if (c.open.length > 0 || item.dives.some((dive) => dive.section === "needs")) {
    const heading = sectionHeading("needs", c.sections);
    const icon = <MessageCircleQuestion aria-hidden className="size-4 shrink-0 text-accent" />;
    if (dismissed) {
      const drafts = commentDraftsOf(reviewId);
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
              return (
                <li key={q.i} className="grid min-w-0 gap-2 rounded-md outline-offset-4" data-question={q.i} data-replied={q.latest === null ? undefined : chains.length}>
                  <p id={asked} className="max-w-measure min-w-0 text-lg/relaxed font-medium wrap-anywhere">
                    <Prose text={q.text} />
                  </p>
                  <div className="grid min-w-0 gap-2" data-no-dive>
                    {q.latest !== null && (
                      <p className="flex min-w-0 items-start gap-1.5 text-xs text-fg-muted" data-question-status={q.latest.n}>
                        <Check aria-hidden className="mt-0.5 size-3 shrink-0 text-accent" />
                        <span className="min-w-0 wrap-anywhere">
                          <span data-question-line>{questionStatus(q.latest)}</span>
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
                    {!settled && <QuestionBox item={item.id} question={q.text} describedBy={asked} onLeave={leaveBox} />}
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
      {bar !== null && createPortal(itemBar, bar)}
      {needsCard}
    </>
  );
}
