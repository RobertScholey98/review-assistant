import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { cn } from "cn";
import { type ChainN, type ChainView, type ItemId, type ItemView, type ReviewView, type SectionId, type UserAction } from "../core/types";
import { revealEntry } from "./navigation/positions";
import { find, focused, isElement, isText, listen } from "./panes/windows";
import { revealConversation } from "./feedback/position";
import { fixForReply } from "./navigation/handback";
import { leadDiscussion } from "./feedback/conversation";
import { MarginDialogs } from "./feedback/MarginDialogs";
import type { Api } from "./api";
import { aboutWhole, anchorOf, chainLayout, chainSection, findQuote, foldsInMargin, foldsOnRetry, indexWords, shiftReport, stack, type ChainLayout, type ChainPlace, type Commenting, type PageShift, type SelectionAnchor } from "./chainPage";
import { inView, NO_WORDS, paint, placeUnder, where, type Place } from "./Selection";
import { chainsOnQuestion, opensQuestion, questionAnchor } from "./needsPage";
import { useSay } from "./hooks";
import { type Notice } from "./notice";
import type { Act } from "./api";
import { type Refusal, refusedNotice, type Submission, type Chains, ChainContext, type ChainHost, beginChain, chainActions, useSends } from "./feedback/chainActions";
import { focusClarification } from "./feedback/ChainEntries";
import { commentsCardOf, QuestionThread, useReplyNews } from "./feedback/WholeComments";
import { type Box, CommentBox, type Paints, ChainCard, type Spot, ChainMarker, ChainItem } from "./feedback/ChainCards";

export { useOpenPrompt } from "./feedback/chainActions";
export { commentOnWhole, CommentsFoot, ReviewComments, QuestionBox, QUESTION_HINT } from "./feedback/WholeComments";

/** The height of a marker, an `icon-xs` button, which the strip stacks them by. */
const MARKER = 24;
const MARKER_GAP = 4;
/** The gap between two chains stacked in the margin, and the gap between the page's edge and the margin. */
const MARGIN_GAP = 8;
const MARGIN_INSET = 16;
/** The gap between the words a card quotes, or its marker, and the card under them. */
const CARD_GAP = 6;

// ---- the layer ----

/** The texts of a section as the page draws them, in page order, without what holds no words of it. */
export function textsIn(section: Element): Text[] {
  const texts: Text[] = [];
  const walker = document.createTreeWalker(section, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (isText(node) && node.parentElement?.closest(NO_WORDS) === null) texts.push(node);
  }
  return texts;
}

/** Where a chain on a selection wants to sit, in viewport pixels, the words it quotes when the page draws them, and whether its section is gone. */
type Want = { readonly top: number; readonly quote: Range | null; readonly gone: boolean };

/** Whether the page lays an element out. A hidden one has no box, and its top reads as if it sat above the page. */
const laidOut = (el: Element): boolean => el.getClientRects().length > 0;

/**
 * Where each chain on a selection in one section wants to sit: level with the first line of its words while the
 * section draws them, or else at the top of the first place that draws the section. A section can be drawn in several
 * places, as the code and tests are in each file's row and the costs are in the agent's `Costs` and the row of other
 * costs, so its words are read across all of them, once for every chain in it. A section held in the rows of the files
 * has its top at the top of the files, since a row that is shut draws none of it. A chain in `gone`, whose section the
 * page doesn't draw, sits at the top of Comments.
 */
function wantsIn(root: HTMLElement, id: SectionId, abouts: readonly (readonly [ChainN, SelectionAnchor])[], gone: ReadonlySet<ChainN>): [ChainN, Want][] {
  const comments = (root.querySelector("[data-comments]") ?? root).getBoundingClientRect().top;
  const nodes = [...root.querySelectorAll(`[data-section="${id}"]`)].filter(laidOut);
  const holder = [...root.querySelectorAll(`[data-section-holds~="${id}"]`)].find(laidOut) ?? nodes[0] ?? null;
  const top = holder?.getBoundingClientRect().top ?? comments;
  const here = abouts.filter(([n]) => !gone.has(n));
  const away: [ChainN, Want][] = abouts.filter(([n]) => gone.has(n)).map(([n]) => [n, { top: comments, quote: null, gone: true }]);
  if (nodes.length === 0) return [...away, ...here.map(([n]): [ChainN, Want] => [n, { top, quote: null, gone: false }])];
  const texts = nodes.flatMap(textsIn);
  const index = indexWords(texts.map((text) => text.data));
  return [
    ...away,
    ...here.map(([n, about]): [ChainN, Want] => {
      const hit = about.kind === "section" ? findQuote(index, about.quote) : null;
      const [first, last] = hit === null ? [undefined, undefined] : [texts[hit.start.text], texts[hit.end.text]];
      if (hit === null || first === undefined || last === undefined) return [n, { top, quote: null, gone: false }];
      const range = document.createRange();
      range.setStart(first, hit.start.offset);
      range.setEnd(last, hit.end.offset + 1);
      return [n, { top: (range.getClientRects()[0] ?? range.getBoundingClientRect()).top, quote: range, gone: false }];
    }),
  ];
}

/** Whether the margin fits beside the page, and how far the page moves for it, from the width of the pane's column. */
function layoutOf(page: HTMLElement, pane: HTMLElement | null, card: number, chains: boolean, privateReview: boolean): ChainPlace {
  if (pane === null) return { layout: "markers", shift: 0 };
  const column = getComputedStyle(pane);
  return chainLayout({
    column: pane.clientWidth - Number.parseFloat(column.paddingLeft) - Number.parseFloat(column.paddingRight),
    page: page.offsetWidth, card, chains,
    // The private sheet already has a 16px gap on each side. Keep the
    // same minimum pane width for full replies as before (320 + 40).
    gap: privateReview ? 0 : MARGIN_INSET,
    leftInset: privateReview ? 40 : 0,
  });
}

/** How the layer draws its chains on selections, where each sits, and where the card open over the content sits. */
type Placed = { readonly layout: ChainLayout; readonly spots: ReadonlyMap<ChainN, Spot>; readonly opened: { readonly n: ChainN; readonly at: Place } | null };

const samePlaced = (a: Placed, b: Placed): boolean =>
  a.layout === b.layout &&
  a.opened?.n === b.opened?.n &&
  a.opened?.at.top === b.opened?.at.top &&
  a.opened?.at.x === b.opened?.at.x &&
  a.spots.size === b.spots.size &&
  [...a.spots].every(([n, spot]) => {
    const other = b.spots.get(n);
    return other?.top === spot.top && other.at === spot.at;
  });

const markerOf = (n: ChainN) => `[data-chain-marker="${n}"]`;
const marginCardOf = (n: ChainN) => `[data-chain-margin] [data-chain-card="${n}"]`;
/** A chain as one layout draws it. The old layout is still drawn as the switch is seen, so each looks only in its own place. */
const drawnIn = (layout: ChainLayout, n: ChainN) => (layout === "margin" ? `[data-chain-margin] ${markerOf(n)}, ${marginCardOf(n)}` : `[data-chain-strip] ${markerOf(n)}`);

/** Open a comment box for the selected passage. */
export type ChainHandle = { comment(from: Commenting): void };

/**
 * Everything about an item's comment chains that no one section owns: the comment box, each chain on a selection, and
 * what a screen reader is told. A column with room for the margin right of the page shows each such chain there as its
 * card, folded to a marker while approved. A narrower one gives each a marker in the strip down the content's right
 * edge, which opens its card over the content. Comments and the box under each question of Needs you draw themselves
 * through `CommentsFoot` and `QuestionBox`.
 */
export function ChainLayer({
  api,
  review,
  item,
  act,
  tell,
  refresh,
  showNotice,
  asked,
  onAsked,
  onShow,
  onShowWhole,
  onItem,
  onShift,
  gone,
  ref,
  children,
}: {
  api: Api;
  review: ReviewView;
  item: ItemView;
  act: Act;
  /** Sends an action and answers why the server refused it, or null. It raises no notice, since the box shows the reason. */
  tell: (action: UserAction) => Promise<string | null>;
  refresh: () => void;
  showNotice: (notice: Notice) => void;
  /** A chain asked to open, by the header's dropdown or a notice's Show. `onAsked` takes the ask back once it is met or can't be. */
  asked: ChainN | null;
  onAsked: () => void;
  /** Asks for a chain of this item to open, wherever the page is by then. */
  onShow: (n: ChainN) => void;
  /** Asks for a chain about the whole review to open, on the overview. */
  onShowWhole: (n: ChainN) => void;
  /** Goes to another item, which a chain's list of the items its changes touched does. */
  onItem: (item: ItemId) => void;
  /**
   * Moves the page and the verdict bar left of centre, for the margin. A size can call it with no render, so it is a
   * setter that stays the same.
   */
  onShift: (shift: PageShift) => void;
  /** The chains whose section the page doesn't draw, from `pageOf`, which sit at the top of Comments. */
  gone: readonly ChainN[];
  ref?: Ref<ChainHandle>;
  children: ReactNode;
}) {
  const goneNow = useRef<ReadonlySet<ChainN>>(new Set());
  goneNow.current = new Set(gone);
  const frame = useRef<HTMLDivElement>(null);
  const settled = review.review.settledAt !== null;

  // A writer prompt has no chain number until the first message is accepted.
  // Opening or closing an untouched prompt never creates a pending request.
  const [questionId, openQuestion] = useState<string | ChainN | null>(null);
  const question = typeof questionId === "string" ? chainsOnQuestion(item, questionId).at(-1)
    : item.chains.find(chain => chain.n === questionId);
  const origin = question?.anchor;
  const prompt = item.content.open.find(text => typeof questionId === "string" ? text === questionId
    : origin?.kind === "section" && questionAnchor(item.id, text).quote === origin.quote);
  const inQuestions = (chain: ChainView) => opensQuestion(chain.anchor, item);
  const inComments = (chain: ChainView) => aboutWhole(chain.anchor) || (inQuestions(chain));
  const marked = item.chains.flatMap((chain) => (aboutWhole(chain.anchor) || inQuestions(chain) ? [] : [{ chain, about: chain.anchor }]));
  const [box, setBox] = useState<Box | null>(null);
  const [card, setCard] = useState<ChainN | null>(null);
  const [selected, selectDiscussion] = useState<ChainN | null>(null);
  const lead = leadDiscussion(marked.map(({ chain }) => chain), selected);
  /** The card over the content opened to be read, which takes the focus itself and leaves the caret out of its box. */
  const [reading, setReading] = useState<ChainN | null>(null);
  const [placed, setPlaced] = useState<Placed>({ layout: "markers", spots: new Map(), opened: null });
  const { layout, spots } = placed;
  const [say, live] = useSay("data-chain-live");
  const sends = useSends(review.review.id);
  /** The chain in the margin or under Comments on its way into view. */
  const [showing, setShowing] = useState<ChainN | null>(null);
  const ids = useRef(0);
  /** What takes the focus once the page shows it: a chain's marker, or its card in the margin. */
  const focusNext = useRef<string | null>(null);
  /** The words each chain on a selection quotes, while the page draws them. */
  const quotes = useRef(new Map<ChainN, Range>());
  /** The chain whose words are painted while its card holds the focus. */
  const painted = useRef<ChainN | null>(null);
  // What the listeners read, as it stands now.
  const state = useRef({ box, card, marked, layout });
  state.current = { box, card, marked, layout };

  // ---- the box ----

  const openBox = (about: SelectionAnchor, rect: DOMRect, surface: HTMLElement | null, words: readonly Range[] | null, back: HTMLElement | null) => {
    const root = surface ?? frame.current;
    if (root === null || settled) return;
    setCard(null);
    paint("comment", words);
    setBox({ id: ++ids.current, about, at: placeUnder(rect, root), surface, back });
  };
  /** Tucks the box away. Its words are kept already. The focus goes back where the box came from, if the box held it. */
  const tuck = () => {
    const open = state.current.box;
    if (open === null) return;
    paint("comment", null);
    const held = find("[data-chain-box]");
    const inside = held?.contains(focused(held)) === true;
    setBox(null);
    if (inside) open.back?.focus({ preventScroll: true });
  };
  const host: ChainHost = { api, review, asked, act, tell, refresh, say, layout: () => state.current.layout, openItem: onItem, showComment: onShow, sections: item.content.sections, story: item.content.story, sends, showNotice };
  /** The comment box's start: the box goes once its chain starts, and the focus to the chain or back to the diff. */
  const startFrom = async (open: Box, text: string, as: Submission): Promise<Refusal | null> => {
    const done = await beginChain(host, open.about, text, as);
    const still = state.current.box?.id === open.id;
    if ("refused" in done) {
      // A box tucked away while its start was on the way can't show the reason, so a notice quotes the words it kept.
      if (!still) showNotice(refusedNotice(done.refused, text));
      return done.refused;
    }
    if (still) {
      paint("comment", null);
      setBox(null);
      selectDiscussion(done.chain);
      if (open.surface !== null) open.surface.closest<HTMLElement>("[data-viewer-body]")?.focus({ preventScroll: true });
      else focusNext.current = `${markerOf(done.chain)}, ${marginCardOf(done.chain)}`;
    }
    return null;
  };

  // ---- the cards ----

  const toggle = (n: ChainN) => {
    setBox(null);
    paint("comment", null);
    const opening = state.current.card !== n;
    setReading(null);
    setCard(opening ? n : null);
    // In the margin the card takes its marker's place, so the focus goes on to the card.
    if (opening && state.current.layout === "margin") {
      setShowing(n);
    }
  };
  const closeCard = () => {
    const n = state.current.card;
    if (n === null) return;
    const inside = frame.current?.querySelector(`[data-chain-card="${n}"]`)?.contains(focused(frame.current)) === true;
    setCard(null);
    // A card in the margin gives its place back to its marker, so the marker takes the focus once it shows.
    if (inside) focusNext.current = markerOf(n);
  };
  /** The card that holds the focus paints the words its chain quotes, and the paint goes with the focus. */
  const paints = (n: ChainN): Paints => ({
    onFocus: () => {
      if ((card === null)) selectDiscussion(n);
      const quote = quotes.current.get(n);
      painted.current = quote === undefined ? null : n;
      paint("chain", quote === undefined ? null : [quote]);
    },
    onBlur: (e) => {
      if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
      painted.current = null;
      paint("chain", null);
    },
  });

  const shared = chainActions(host);
  const chains: Chains = {
    ...shared,
    inComments,
    openPrompt: undefined,
    approve: async (n) => {
      const now = state.current;
      // A card in the margin folds to its marker once its chain is approved, so the marker takes the focus.
      const folds = now.layout === "margin" && now.card !== n && now.marked.some(({ chain }) => chain.n === n);
      if (folds) focusNext.current = markerOf(n);
      const done = await shared.approve(n);
      if (!done && folds) focusNext.current = null;
      return done;
    },
    retry: async (round, n) => {
      const now = state.current;
      const chain = now.marked.find(({ chain }) => chain.n === n)?.chain;
      // Retry goes with the round's reason, and a card in the margin folds to its marker once the round is at work again.
      const folds = now.layout === "margin" && now.card !== n && chain !== undefined && foldsOnRetry(chain);
      if (folds) focusNext.current = markerOf(n);
      const done = await shared.retry(round, n);
      if (!done && folds) focusNext.current = null;
      return done;
    },
  };

  useImperativeHandle(ref, () => ({
    comment: (from) => {
      const { box: rect, surface, words } = from;
      const about = anchorOf(item.id, from);
      // A part of Evidence has no heading that takes the focus, so the box goes back to the block's heading.
      const node = frame.current?.querySelector(`[data-section="${chainSection(about)}"]`);
      const heading = node?.querySelector<HTMLElement>("[data-section-heading], [data-fold-toggle]") ?? node?.closest("section")?.querySelector<HTMLElement>("[data-section-heading]") ?? null;
      openBox(about, rect, surface, words, surface === null ? heading : surface.closest<HTMLElement>("[data-viewer-body]"));
    },
  }));

  // A press outside the box tucks it away, and one outside the open card and its marker closes the card.
  useEffect(() => {
    const outside = (e: Event) => {
      const el = isElement(e.target) ? e.target : null;
      // Removing the space under a card on pointer down would move
      // a Comments button before its click lands.
      if (e.type !== (el?.closest("[data-conversation-space]") ? "click" : "pointerdown")) return;
      if (el === null || el.closest("[data-slot='toast'], [data-slot='dialog-content'], [data-slot='dialog-overlay'], [data-model-picker]") !== null) return;
      if (state.current.box !== null && el.closest("[data-chain-box]") === null) tuck();
      const n = state.current.card;
      if (n !== null && el.closest(`[data-chain-card="${n}"], [data-chain-marker="${n}"], [data-chain-margin] [data-chain-marker]`) === null) setCard(null);
    };
    const stops = [listen("document", "pointerdown", outside), listen("document", "click", outside)];
    return () => stops.forEach(stop => stop());
  }, []);
  // A settle takes the box away. Its words wait in the drafts, which the settle quotes. The painted words go with the page.
  useEffect(() => {
    if (settled) tuck();
  }, [settled]);
  // A marker expansion stops being temporary when the same card becomes
  // the main discussion. Its existing focus and contents stay in place.
  useEffect(() => {
    if (layout === "margin" && marked.some(({ chain }) => chain.n === card && ((chain.n === lead)))) setCard(null);
  }, [layout, card, item.chains, lead]);
  useEffect(
    () => () => {
      paint("comment", null);
      paint("chain", null);
    },
    [],
  );

  // ---- a chain to show ----

  /**
   * Opens a chain where the page draws it: a marker's card over the content, which brings itself into view, or a card
   * in the margin or under Comments, which `showing` brings into view with the focus once it is drawn.
   */
  const show = (n: ChainN) => {
    const now = state.current;
    const onSelection = now.marked.find(({ chain }) => chain.n === n)?.chain;
    setBox(null);
    paint("comment", null);

    if (onSelection) {
      selectDiscussion(n);
      if (!foldsInMargin(onSelection)) setCard(null);
    }
    if (onSelection !== undefined && now.layout === "markers") {
      setReading(n);
      return setCard(n);
    }
    if (onSelection !== undefined && foldsInMargin(onSelection)) setCard(n);
    setShowing(n);
  };

  // A reply that lands is news, and a notice says so of the replies out of sight. The chains about the whole review show
  // only on the overview, so a reply on one is news here too, and its notice's Show goes there.
  const shownHere = (chain: ChainView) => chain.n === question?.n || chain.n === state.current.card || (inComments(chain) && inView(frame.current?.querySelector(commentsCardOf(chain.n))));
  useReplyNews(item.chains, shownHere, () => state.current.layout, say, showNotice, onShow);
  useReplyNews(review.chains, () => false, () => "markers", say, showNotice, onShowWhole);

  // ---- where the chains sit ----

  /** The pane the page is centred in, and the width of a card in the margin, read once for the layer. */
  const column = useRef<{ readonly pane: HTMLElement | null; readonly card: number } | null>(null);
  /** Where the latest measure placed the chains. `placed` holds the same once the render it asked for comes. */
  const measured = useRef<Placed | null>(null);
  /** The shift the layer last reported and whether the item had a chain in the margin then, or null before its first. */
  const shifted = useRef<{ readonly px: number; readonly chains: boolean } | null>(null);
  const measure = () => {
    const root = frame.current;
    const { pane, card: cardWidth } = column.current ?? { pane: null, card: 0 };
    if (root === null) return;
    const origin = root.getBoundingClientRect();
    const now = state.current;
    const chains = now.marked.length > 0;
    const { layout, shift } = layoutOf(root, pane, cardWidth, chains, true);
    const last = shifted.current;
    const report = shiftReport(last?.px ?? null, shift, last !== null && last.chains !== chains ? "chains" : "width");
    if (report !== null) onShift(report);
    shifted.current = { px: shift, chains };
    // Each layout draws a chain as a different element, so a switch closes the open card, and the focus in a chain's
    // card or marker goes on to that chain as the new layout draws it.
    const moved = layout !== now.layout;
    if (moved) {
      const held = focused(root)?.closest<HTMLElement>("[data-chain-card], [data-chain-marker]");
      const n = held != null && root.contains(held) ? (held.dataset.chainCard ?? held.dataset.chainMarker) : undefined;
      const chain = now.marked.find(({ chain }) => String(chain.n) === n)?.chain;
      if (chain !== undefined) focusNext.current = drawnIn(layout, chain.n);
      setCard(null);
    }
    const bySection = new Map<SectionId, [ChainN, SelectionAnchor][]>();
    for (const { chain, about } of now.marked) {
      const id = chainSection(about);
      bySection.set(id, [...(bySection.get(id) ?? []), [chain.n, about]]);
    }
    const wants = new Map([...bySection].flatMap(([id, abouts]) => wantsIn(root, id, abouts, goneNow.current)));
    quotes.current = new Map([...wants].flatMap(([n, want]) => (want.quote === null ? [] : [[n, want.quote] as const])));
    // In the margin each chain is as tall as its card or marker was drawn. One not drawn yet counts as a marker, and the
    // measure after it is drawn stacks it by its own height.
    const height = (n: ChainN) => (layout === "margin" ? root.querySelector<HTMLElement>(`[data-margin-chain="${n}"]`)?.offsetHeight : undefined) ?? MARKER;
    const tops = stack(
      [...wants].map(([key, want]) => ({ key, top: Math.round(want.top - origin.top), height: height(key) })),
      layout === "margin" ? MARGIN_GAP : MARKER_GAP,
    );
    const spots = new Map([...tops].map(([n, top]): [ChainN, Spot] => [n, { top, at: wants.get(n)?.gone === true ? "gone" : wants.get(n)?.quote == null ? "section" : "quote" }]));
    // A card over the content opens under the words it quotes, or under its marker at the strip's end.
    const open = layout === "markers" && !moved ? now.card : null;
    const openTop = open === null ? undefined : tops.get(open);
    const quote = open === null ? null : (wants.get(open)?.quote?.getBoundingClientRect() ?? null);
    const opened =
      open === null || openTop === undefined
        ? null
        : { n: open, at: quote === null ? { top: openTop + MARKER + CARD_GAP, x: root.clientWidth } : { top: Math.round(quote.bottom - origin.top + CARD_GAP), x: Math.round(quote.left + quote.width / 2 - origin.left) } };
    const next = { layout, spots, opened };
    measured.current = next;
    setPlaced((before) => (samePlaced(before, next) ? before : next));
  };
  // Every render may move a quote: a fold opened or shut, or the item's words rewritten. A picture that loads, a dive
  // row that changes, a column that narrows or a card whose box grows moves them with no render here, and a size says so.
  const sizes = useRef<ResizeObserver | null>(null);
  useLayoutEffect(() => {
    const root = frame.current;
    if (root === null) return;
    column.current = { pane: root.closest<HTMLElement>("[data-slot='scroll-pane']"), card: Number.parseFloat(getComputedStyle(root).getPropertyValue("--spacing-margin")) };
    const watch = new ResizeObserver(() => measure());
    sizes.current = watch;
    watch.observe(root);
    if (column.current.pane !== null) watch.observe(column.current.pane);
    return () => {
      watch.disconnect();
      if ((shifted.current?.px ?? 0) !== 0) onShift({ px: 0, glide: false });
      shifted.current = null;
    };
  }, []);
  useLayoutEffect(measure);
  // A chain asked for opens once the layer has placed this item's chains, so it opens as the column draws it. One the
  // item lacks, or the page doesn't place, is dropped.
  useLayoutEffect(() => {
    if (asked === null || measured.current === null || !samePlaced(placed, measured.current)) return;
    const chain = item.chains.find((other) => other.n === asked);
    onAsked();
    if (chain !== undefined && (aboutWhole(chain.anchor) || inQuestions(chain) || placed.spots.has(chain.n))) show(chain.n);
  }, [asked, item, placed]);
  // A card on its way into view takes the focus once it is drawn and placed. One the page no longer draws there is let go.
  useLayoutEffect(() => {
    if (showing === null) return;
    const chain = item.chains.find((other) => other.n === showing);
    if (chain === undefined || (!inComments(chain) && layout === "markers")) return setShowing(null);
    if (!inComments(chain) && measured.current && !samePlaced(placed, measured.current)) return;
    const target = frame.current?.querySelector<HTMLElement>(inComments(chain) ? commentsCardOf(chain.n) : marginCardOf(chain.n));
    if (target == null) return;
    // An exact fix link will be restored by the workspace on the next frame.
    // Land on the same reply immediately instead of visiting the footer first.
    const work = chains.returned.get(chain.n);
    if (work && inComments(chain) && fixForReply(review, chain, work) && work.request.replySeq === chain.entries.at(-1)?.seq) {
      const entry = target.closest("[data-comments]")?.querySelector<HTMLElement>(`[data-chain-seq="${chain.n}-${work.request.replySeq}"]`);
      const pane = entry?.closest<HTMLElement>("[data-page-scroll]");
      if (entry && pane) {
        revealEntry(pane, entry);
        return setShowing(null);
      }
    }
    target.focus({ preventScroll: true });
    // A card is drawn out of sight until it is placed, and takes no focus until then.
    if (!target.contains(focused(target))) return;
    if (!focusClarification(target)) revealConversation(target);
    setShowing(null);
  });
  /** Each chain in the margin is watched while it is drawn. */
  const watchChain = useCallback((el: HTMLLIElement | null) => {
    const watch = sizes.current;
    if (el === null || watch === null) return;
    watch.observe(el);
    return () => watch.unobserve(el);
  }, []);
  useLayoutEffect(() => {
    // The viewer can take away the place a box sits in. The box is tucked away then.
    if (box?.surface != null && !box.surface.isConnected) tuck();
    // A card that folded to its marker with the focus in it takes its paint with it.
    const shown = painted.current;
    if (shown !== null && frame.current?.querySelector(`[data-chain-card="${shown}"]`)?.contains(focused(frame.current)) !== true) {
      painted.current = null;
      paint("chain", null);
    }
    const next = focusNext.current;
    if (next === null) return;
    const target = frame.current?.querySelector<HTMLElement>(next);
    if (target == null) return;
    target.focus({ preventScroll: true });
    // A card is drawn out of sight until it is placed, and takes no focus until then.
    if (target.contains(focused(target))) focusNext.current = null;
  });

  // A temporary expansion replaces the lead discussion until dismissed.
  // Never stack a blank reply box for each selection in the private rail.
  const folded = (chain: ChainView) => (chain.n !== (card ?? lead));
  const top = (n: ChainN) => spots.get(n)?.top ?? 0;
  const opened = placed.opened !== null && placed.opened.n === card ? marked.find(({ chain }) => chain.n === card)?.chain : undefined;
  return (
    <div ref={frame} className={cn("relative grid min-w-0 gap-4", "px-4")} data-chain-layer={layout}>
      <ChainContext.Provider value={chains}>
        {children}
        {layout === "markers" &&
          marked.map(({ chain }) => {
            const spot = spots.get(chain.n);
            return spot === undefined ? null : (
              <div key={chain.n} className={cn("absolute", "-right-3")} style={{ top: spot.top }} data-no-dive data-chain-strip>
                <ChainMarker chain={chain} at={spot.at} open={card === chain.n} dialog onToggle={() => toggle(chain.n)} />
              </div>
            );
          })}
        {prompt && <QuestionThread item={item} prompt={prompt} chain={question} close={() => openQuestion(null)} />}
        <MarginDialogs>
          {layout === "margin" && marked.length > 0 && (
            <ul aria-label="Comments beside the item" className="absolute inset-y-0 w-margin" style={{ left: "100%" }} data-no-dive data-chain-margin>
              {/* Drawn top down, so Tab walks the margin in the order it reads. */}
              {[...marked]
                .sort((a, b) => top(a.chain.n) - top(b.chain.n))
                .map(({ chain }) => {
                  const spot = spots.get(chain.n);
                  // A chain not placed yet is drawn out of sight, so the next measure has its height.
                  const at = { top: spot?.top ?? 0, visibility: spot === undefined ? "hidden" : undefined } as const;
                  return folded(chain) ? (
                    <li key={chain.n} ref={watchChain} className="absolute inset-x-0 flex" style={at} data-margin-chain={chain.n}>
                      <ChainMarker chain={chain} at={spot?.at} open={false} dialog={false} onToggle={() => toggle(chain.n)} />
                    </li>
                  ) : (
                    <ChainItem
                      key={chain.n}
                      ref={watchChain}
                      chain={chain}
                      onClose={card === chain.n && (true) ? closeCard : undefined}
                      chips={false}
                      gone={spot?.at === "gone"}
                      className="absolute inset-x-0"
                      style={at}
                      {...paints(chain.n)}
                      data-margin-chain={chain.n}
                    />
                  );
                })}
            </ul>
          )}
          {opened !== undefined && placed.opened !== null && <ChainCard key={opened.n} chain={opened} at={placed.opened.at} gone={spots.get(opened.n)?.at === "gone"} caret={reading !== opened.n} paints={paints(opened.n)} onClose={closeCard} />}
        </MarginDialogs>
        {box !== null && !settled && where(<CommentBox key={box.id} open={box} onConfirm={(text, as) => startFrom(box, text, as)} onTuck={tuck} />, box.surface)}
      </ChainContext.Provider>
      {live}
    </div>
  );
}
