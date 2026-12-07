import { Check, ChevronDown, CircleCheck, MessageSquareMore, MessageSquarePlus, MessageSquareReply, MessageSquareText, X, type LucideIcon } from "lucide-react";
import { createContext, useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { Button } from "@/components/ui/button";
import { SubmitKey } from "@/components/ui/kbd";
import { OverlayPanel, PopoverFooter } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { Hint } from "@/components/ui/tooltip";
import { cn } from "cn";
import { CHAIN_STATE_LABEL } from "../core/machines";
import { SECTION_HEADING, type ChainAnchor, type ChainN, type ChainState, type ChainView, type ItemView, type ReviewView, type SectionId, type UserAction } from "../core/types";
import { plainProse } from "../core/voice";
import type { Api } from "./api";
import { commentDraftsOf } from "./chainDrafts";
import { anchorOf, chainName, chainSection, draftKey, entryWho, findQuote, indexWords, stack, type Commenting, type DraftFor, type SelectionAnchor } from "./chainPage";
import { sendOnChord } from "./Composer";
import { FromDiff, NO_WORDS, paint, placeUnder, useCaret, useLeft, where, type Place } from "./Dives";
import { failedTitle, type Notice } from "./notice";
import { Prose, Section } from "./page";
import { Tag, TONE_TEXT, type Tone } from "./status";
import type { Act } from "./Threads";

/** Each state's hue and glyph, so no state is told by colour alone. */
const CHAIN_LOOK: Record<ChainState, { readonly tone: Tone; readonly icon: LucideIcon }> = {
  open: { tone: "accent", icon: MessageSquareText },
  working: { tone: "info", icon: MessageSquareMore },
  waiting: { tone: "warning", icon: MessageSquareReply },
  approved: { tone: "success", icon: CircleCheck },
};

/** The height of a marker, an `icon-xs` button, which the strip stacks them by. */
const MARKER = 24;
const MARKER_GAP = 4;
/** The gap between the words a card quotes, or its marker, and the card under them. */
const CARD_GAP = 6;

/** What the page's parts ask of the chain layer. */
type Chains = {
  /** True on a settled review, whose chains are read and take nothing. */
  readonly settled: boolean;
  /** The words left in each box of the review, by `draftKey`. */
  readonly drafts: Map<string, string>;
  /** Each of these answers why the server refused the words, or null once it has them. */
  readonly start: (about: ChainAnchor, text: string) => Promise<string | null>;
  readonly request: (n: ChainN, text: string) => Promise<string | null>;
  readonly approve: (n: ChainN) => Promise<boolean>;
  /** Opens the comment box at a question of Needs you, quoting it. */
  readonly answer: (question: string, from: HTMLElement) => void;
};

const ChainContext = createContext<Chains | null>(null);

// ---- the user's words ----

/**
 * A box for the user's words and its one confirm button, Request change. The words are kept for the review as the user
 * types, so a box tucked away or left on another item opens with them again. A confirm the server refuses leaves them
 * in the box under the reason. The button and the box are off while a confirm is on its way, since two posts make two
 * chains.
 */
function RequestBox({
  draft,
  confirm,
  label,
  placeholder,
  hint,
  boxRef,
  grows = false,
}: {
  draft: DraftFor;
  confirm: (text: string) => Promise<string | null>;
  label: string;
  placeholder: string;
  /** The hint a box over the page shows in its footer. A box in the page has none. */
  hint?: string;
  boxRef?: Ref<HTMLTextAreaElement>;
  /** A chain's box for next words starts one line tall, and grows once it has the focus or holds words. */
  grows?: boolean;
}) {
  const chains = useContext(ChainContext);
  const key = draftKey(draft);
  const [text, setText] = useState(() => chains?.drafts.get(key) ?? "");
  const [refused, setRefused] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const words = useRef<HTMLTextAreaElement | null>(null);
  if (chains === null) return null;
  const canSend = !sending && text.trim() !== "";
  const write = (next: string) => {
    setText(next);
    if (next === "") chains.drafts.delete(key);
    else chains.drafts.set(key, next);
  };
  const hold = (el: HTMLTextAreaElement | null) => {
    words.current = el;
    if (typeof boxRef === "function") boxRef(el);
    else if (boxRef != null) boxRef.current = el;
  };
  const send = async () => {
    if (!canSend) return;
    // The button is about to switch off, so the caret goes to the box rather than fall to the page, where Esc would miss it.
    words.current?.focus({ preventScroll: true });
    setSending(true);
    setRefused(null);
    const why = await confirm(text.trim());
    setSending(false);
    if (why === null) write("");
    else setRefused(why);
  };
  const button = (
    <SubmitKey disabled={!canSend}>
      <Button disabled={!canSend} onClick={() => void send()} data-chain-confirm>
        Request change
      </Button>
    </SubmitKey>
  );
  return (
    <>
      <div className="grid min-w-0 gap-1.5">
        {refused !== null && (
          <p role="alert" className="text-xs text-danger wrap-anywhere" data-chain-reason>
            {refused}
          </p>
        )}
        <Textarea
          ref={hold}
          value={text}
          onChange={(e) => write(e.target.value)}
          onKeyDown={(e) => sendOnChord(e, () => void send())}
          placeholder={placeholder}
          aria-label={label}
          rows={grows ? 1 : 2}
          readOnly={sending}
          className={cn("max-h-shot resize-none overflow-y-auto", grows && "min-h-0 not-placeholder-shown:min-h-16 focus:min-h-16")}
          data-chain-words
        />
      </div>
      {/* Ask goes beside Request change once a chain can be asked. */}
      {hint === undefined ? <div className="flex min-w-0 items-center justify-end gap-1.5">{button}</div> : <PopoverFooter hint={hint}>{button}</PopoverFooter>}
    </>
  );
}

/** The comment box that is open: what its chain would be about, where it sits, and what takes the focus back once it is tucked away. */
type Box = { readonly id: number; readonly about: SelectionAnchor; readonly at: Place; readonly surface: HTMLElement | null; readonly back: HTMLElement | null };

/**
 * The box a comment starts in, at the selection or the question it quotes. It is a dialog that is not modal, named
 * Comment and described by the quote. Esc, the tuck button and a press outside tuck it away, and its words wait.
 */
function CommentBox({ open, onConfirm, onTuck }: { open: Box; onConfirm: (text: string) => Promise<string | null>; onTuck: () => void }) {
  const id = useId();
  const [heading, quote] = [`${id}-heading`, `${id}-quote`];
  const { ref: panel, left } = useLeft(open.at.x, 0);
  const box = useRef<HTMLTextAreaElement>(null);
  useCaret(box, left !== null, "[data-chain-box]");
  return (
    <OverlayPanel
      ref={panel}
      size="md"
      role="dialog"
      aria-modal="false"
      aria-labelledby={heading}
      aria-describedby={quote}
      style={{ top: open.at.top, left: left ?? 0, visibility: left === null ? "hidden" : undefined }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        // The box keeps its own Escape, so the viewer beside the page stays open.
        e.stopPropagation();
        onTuck();
      }}
      data-no-dive
      data-chain-box={open.about.kind}
    >
      <div className="flex min-w-0 items-center gap-1">
        <h2 id={heading} className="min-w-0 flex-1 text-sm font-semibold">
          Comment
        </h2>
        <Hint label="Tuck away" shortcut="Esc" side="top" align="end">
          <Button variant="ghost" size="icon-xs" aria-label="Tuck away" onClick={onTuck} data-chain-tuck>
            <ChevronDown aria-hidden />
          </Button>
        </Hint>
      </div>
      {open.about.kind === "diff" && <FromDiff spot={open.about.diff} />}
      <p id={quote} className="line-clamp-2 min-w-0 border-l-2 border-accent pl-2 text-xs text-fg-muted wrap-anywhere" data-chain-quote>
        {open.about.quote}
      </p>
      <RequestBox draft={open.about} confirm={onConfirm} label="Your comment" placeholder="Say what should change" hint="Esc tucks this away" boxRef={box} />
    </OverlayPanel>
  );
}

// ---- a chain ----

/** A chain's state, its heading and Approve, which resolves it. A settled review offers no Approve. */
function ChainHead({ chain, heading, children }: { chain: ChainView; heading: ReactNode; children?: ReactNode }) {
  const chains = useContext(ChainContext);
  const [approving, setApproving] = useState(false);
  if (chains === null) return null;
  const look = CHAIN_LOOK[chain.state];
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Tag tone={look.tone} data-chain-state={chain.state}>
        <look.icon aria-hidden className="size-3" />
        {CHAIN_STATE_LABEL[chain.state]}
      </Tag>
      {heading}
      {!chains.settled && chain.state !== "approved" && (
        <Button
          size="xs"
          disabled={approving}
          aria-label={`Approve ${chainName(chain)}`}
          onClick={(e) => {
            // Approve goes once the chain is approved, so the caret moves to the chain's box first.
            e.currentTarget.closest("[data-chain-card]")?.querySelector<HTMLElement>("[data-chain-words]")?.focus({ preventScroll: true });
            setApproving(true);
            void chains.approve(chain.n).then(() => setApproving(false));
          }}
          data-chain-approve
        >
          <Check aria-hidden />
          Approve
        </Button>
      )}
      {children}
    </div>
  );
}

/** What a chain quotes, then its entries, oldest first. */
function ChainWords({ chain }: { chain: ChainView }) {
  return (
    <>
      {chain.anchor.kind === "diff" && <FromDiff spot={chain.anchor.diff} />}
      {chain.anchor.kind !== "item" && (
        <blockquote className="min-w-0 border-l-2 border-border-strong pl-3 text-sm whitespace-pre-line text-fg-muted wrap-anywhere" data-chain-quote>
          {chain.anchor.quote}
        </blockquote>
      )}
      <ol role="log" aria-label="The comment so far" className="grid min-w-0 gap-2" data-chain-log>
        {chain.entries.map((entry) => (
          <li key={entry.seq} className="grid min-w-0 gap-0.5" data-chain-entry={entry.kind}>
            <span className="text-xs text-fg-muted" data-chain-who>
              {entryWho(entry)}
            </span>
            <p className="text-sm whitespace-pre-line wrap-anywhere" data-chain-text>
              {entry.kind === "reply" ? <Prose text={entry.text} /> : entry.text}
            </p>
          </li>
        ))}
      </ol>
    </>
  );
}

/** The box for the user's next words in a chain. A settled review has none. */
function NextWords({ chain, hint, boxRef }: { chain: ChainView; hint?: string; boxRef?: Ref<HTMLTextAreaElement> }) {
  const chains = useContext(ChainContext);
  if (chains === null || chains.settled) return null;
  return <RequestBox draft={{ kind: "chain", n: chain.n }} confirm={(text) => chains.request(chain.n, text)} label={`Your next words on the ${chainName(chain)}`} placeholder="Say more, or answer the reply" hint={hint} boxRef={boxRef} grows />;
}

/**
 * A chain's card over the content, which its marker opens. It opens under the words it quotes, as the comment box does,
 * so they stay in sight, or under its marker when the page doesn't draw them. It is a dialog that is not modal. Esc and
 * a press outside close it, and its box's words wait.
 */
function ChainCard({ chain, at, onClose }: { chain: ChainView; at: Place; onClose: () => void }) {
  const id = useId();
  const heading = `${id}-heading`;
  const { ref: panel, left } = useLeft(at.x, 0);
  const placed = left !== null;
  const box = useRef<HTMLTextAreaElement>(null);
  useCaret(box, placed, "[data-chain-card]");
  useLayoutEffect(() => {
    if (placed && box.current === null) panel.current?.focus({ preventScroll: true });
  }, [placed, panel]);
  return (
    <OverlayPanel
      ref={panel}
      size="md"
      role="dialog"
      aria-modal="false"
      aria-labelledby={heading}
      tabIndex={-1}
      style={{ top: at.top, left: left ?? 0, visibility: placed ? undefined : "hidden" }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onClose();
      }}
      data-no-dive
      data-chain-card={chain.n}
    >
      <ChainHead
        chain={chain}
        heading={
          <h2 id={heading} className="min-w-0 flex-1 text-sm font-semibold">
            Comment
          </h2>
        }
      >
        <Hint label="Close" shortcut="Esc" side="top" align="end">
          <Button variant="ghost" size="icon-xs" aria-label="Close" onClick={onClose} data-chain-close>
            <X aria-hidden />
          </Button>
        </Hint>
      </ChainHead>
      <ChainWords chain={chain} />
      <NextWords chain={chain} hint="Esc closes this" boxRef={box} />
    </OverlayPanel>
  );
}

/** Where a chain's marker sits, level with its quote or at the top of its section, and where its card opens. */
type Spot = { readonly top: number; readonly at: "quote" | "section"; readonly card: Place };

/** A chain's marker on the content's edge, which opens its card. Its name says the chain's state and the words it quotes. */
function ChainMarker({ chain, spot, open, onToggle }: { chain: ChainView; spot: Spot; open: boolean; onToggle: () => void }) {
  const look = CHAIN_LOOK[chain.state];
  const name = `${CHAIN_STATE_LABEL[chain.state]} ${chainName(chain)}`;
  return (
    // No hint: the marker takes the focus once its chain starts, and a hint would cover the words it marks.
    <div className="absolute right-0" style={{ top: spot.top }} data-no-dive>
      <Button variant="outline" size="icon-xs" aria-label={name} aria-expanded={open} aria-haspopup="dialog" onClick={onToggle} data-chain-marker={chain.n} data-chain-state={chain.state} data-marker-at={spot.at}>
        <look.icon aria-hidden className={TONE_TEXT[look.tone]} />
      </Button>
    </div>
  );
}

// ---- the item's foot ----

/** A chain about the whole item, as a card in the Comments section. */
function ItemChain({ chain }: { chain: ChainView }) {
  return (
    <li className="grid min-w-0 gap-3 rounded-md p-3 ring-1 ring-border" data-chain-card={chain.n}>
      <ChainHead chain={chain} heading={<h3 className="sr-only">{chainName(chain)}</h3>} />
      <ChainWords chain={chain} />
      <NextWords chain={chain} />
    </li>
  );
}

/**
 * The foot of the item's content, after the folds and before Threads: each chain about the whole item, then a box that
 * starts a new one. A settled review shows its chains here and no box, and leaves the section out when there are none.
 */
export function CommentsFoot({ item }: { item: ItemView }) {
  const chains = useContext(ChainContext);
  if (chains === null) return null;
  const whole = item.chains.filter((chain) => chain.anchor.kind === "item");
  if (chains.settled && whole.length === 0) return null;
  const about: ChainAnchor = { kind: "item", item: item.id };
  return (
    <Section heading="Comments" note={chains.settled ? undefined : "Words about the whole item. Select words above to comment on them."} data-comments data-no-dive>
      {whole.length > 0 && (
        <ul className="grid min-w-0 gap-2" data-comments-list>
          {whole.map((chain) => (
            <ItemChain key={chain.n} chain={chain} />
          ))}
        </ul>
      )}
      {!chains.settled && (
        <div className="grid min-w-0 gap-2" data-comments-new>
          <RequestBox draft={about} confirm={(text) => chains.start(about, text)} label="A comment on the whole item" placeholder="Comment on the whole item" />
        </div>
      )}
    </Section>
  );
}

/** Answer on a question of Needs you, which opens the comment box quoting it. A settled review has none. */
export function AnswerButton({ question }: { question: string }) {
  const chains = useContext(ChainContext);
  if (chains === null || chains.settled) return null;
  return (
    <Button variant="ghost" size="xs" aria-label={`Answer: ${plainProse(question)}`} aria-haspopup="dialog" onClick={(e) => chains.answer(question, e.currentTarget)} data-answer>
      <MessageSquarePlus aria-hidden />
      Answer
    </Button>
  );
}

// ---- the layer ----

/** The texts of a section as the page draws them, in page order, without what holds no words of it. */
function textsIn(section: Element): Text[] {
  const texts: Text[] = [];
  const walker = document.createTreeWalker(section, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node instanceof Text && node.parentElement?.closest(NO_WORDS) === null) texts.push(node);
  }
  return texts;
}

/** Where a chain on a selection wants its marker, in viewport pixels, and the box of the words it quotes when the page draws them. */
type Want = { readonly top: number; readonly quote: DOMRect | null };

/**
 * Where each chain on a selection in one section wants its marker: level with the first line of its words while the
 * section draws them, or else at the section's top. A section the page leaves out puts them at the top of Comments. The
 * section's words are read once, for every chain in it.
 */
function wantsIn(root: HTMLElement, id: SectionId, abouts: readonly (readonly [ChainN, SelectionAnchor])[]): [ChainN, Want][] {
  const section = root.querySelector(`[data-section="${id}"]`);
  const top = (section ?? root.querySelector("[data-comments]") ?? root).getBoundingClientRect().top;
  if (section === null) return abouts.map(([n]) => [n, { top, quote: null }]);
  const texts = textsIn(section);
  const index = indexWords(texts.map((text) => text.data));
  return abouts.map(([n, about]) => {
    const hit = about.kind === "section" ? findQuote(index, about.quote) : null;
    const [first, last] = hit === null ? [undefined, undefined] : [texts[hit.start.text], texts[hit.end.text]];
    if (hit === null || first === undefined || last === undefined) return [n, { top, quote: null }];
    const range = document.createRange();
    range.setStart(first, hit.start.offset);
    range.setEnd(last, hit.end.offset + 1);
    return [n, { top: (range.getClientRects()[0] ?? range.getBoundingClientRect()).top, quote: range.getBoundingClientRect() }];
  });
}

const sameSpots = (a: ReadonlyMap<ChainN, Spot>, b: ReadonlyMap<ChainN, Spot>): boolean =>
  a.size === b.size &&
  [...a].every(([n, spot]) => {
    const other = b.get(n);
    return other?.top === spot.top && other.at === spot.at && other.card.top === spot.card.top && other.card.x === spot.card.x;
  });

/** What the item page asks of the chain layer from outside it: a selection the dive layer read, for a comment's box. */
export type ChainHandle = { comment(from: Commenting): void };

/**
 * Everything about an item's comment chains that no one section owns: the comment box, a marker on the content's edge for
 * each chain on a selection, the card a marker opens, and what a screen reader is told. Comments and Answer draw
 * themselves through `CommentsFoot` and `AnswerButton`. The strip down the right holds the markers.
 */
export function ChainLayer({
  api,
  review,
  item,
  act,
  tell,
  refresh,
  showNotice,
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
  ref?: Ref<ChainHandle>;
  children: ReactNode;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const reviewId = review.review.id;
  const settled = review.review.settledAt !== null;
  const drafts = commentDraftsOf(reviewId);
  const marked = item.chains.flatMap((chain) => (chain.anchor.kind === "item" ? [] : [{ chain, about: chain.anchor }]));
  const [box, setBox] = useState<Box | null>(null);
  const [card, setCard] = useState<ChainN | null>(null);
  const [places, setPlaces] = useState<ReadonlyMap<ChainN, Spot>>(new Map());
  const [said, setSaid] = useState({ text: "", turn: 0 });
  const ids = useRef(0);
  /** The chain whose marker takes the focus once the page shows it. */
  const focusNext = useRef<ChainN | null>(null);
  // What the listeners read, as it stands now.
  const state = useRef({ box, card, marked });
  state.current = { box, card, marked };

  const say = (text: string) => setSaid((before) => ({ text, turn: before.turn + 1 }));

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
    const inside = document.querySelector("[data-chain-box]")?.contains(document.activeElement) === true;
    setBox(null);
    if (inside) open.back?.focus({ preventScroll: true });
  };
  /** Starts a chain, and answers the server's reason when it refuses, or the chain's number. */
  const begin = async (about: ChainAnchor, text: string): Promise<{ readonly refused: string } | { readonly chain: ChainN }> => {
    const result = await api.startChain(reviewId, { about, text });
    if (!result.ok) return { refused: result.error.message };
    say(about.kind === "section" || about.kind === "diff" ? `Comment added. Its marker sits by ${SECTION_HEADING[chainSection(about)]}.` : "Comment added under Comments.");
    refresh();
    return { chain: result.data.chain };
  };
  const refusal = (why: string) => `${failedTitle("comment")}. ${why}`;
  /** The comment box's start: the box goes once its chain starts, and the focus to the chain's marker or back to the diff. */
  const startFrom = async (open: Box, text: string): Promise<string | null> => {
    const done = await begin(open.about, text);
    const still = state.current.box?.id === open.id;
    if ("refused" in done) {
      // A box tucked away while its start was on the way can't show the reason, so a notice quotes the words it kept.
      if (!still) showNotice({ title: failedTitle("comment"), detail: `${done.refused}\n${text}` });
      return refusal(done.refused);
    }
    if (still) {
      paint("comment", null);
      setBox(null);
      if (open.surface !== null) open.surface.closest<HTMLElement>("[data-viewer-body]")?.focus({ preventScroll: true });
      else focusNext.current = done.chain;
    }
    return null;
  };

  // ---- the cards ----

  const toggle = (n: ChainN) => {
    setBox(null);
    paint("comment", null);
    setCard((open) => (open === n ? null : n));
  };
  const closeCard = () => {
    const n = state.current.card;
    if (n === null) return;
    // Ask for this chain's card: the cards under Comments come earlier in the page.
    const inside = frame.current?.querySelector(`[data-chain-card="${n}"]`)?.contains(document.activeElement) === true;
    setCard(null);
    if (inside) frame.current?.querySelector<HTMLElement>(`[data-chain-marker="${n}"]`)?.focus({ preventScroll: true });
  };

  const chains: Chains = {
    settled,
    drafts,
    start: async (about, text) => {
      const done = await begin(about, text);
      return "refused" in done ? refusal(done.refused) : null;
    },
    request: async (n, text) => {
      const action: UserAction = { kind: "request_chain", chain: n, text };
      const why = await tell(action);
      if (why !== null) return `${failedTitle(action)}. ${why}`;
      say("Your words were added to the comment.");
      return null;
    },
    approve: async (n) => {
      const done = await act({ kind: "approve_chain", chain: n });
      if (done) say("Comment approved.");
      return done;
    },
    answer: (question, from) => {
      const row = from.closest("[data-question]") ?? from;
      openBox({ kind: "section", item: item.id, section: "needs", quote: plainProse(question) }, row.getBoundingClientRect(), null, null, from);
    },
  };

  useImperativeHandle(ref, () => ({
    comment: (from) => {
      const { box: rect, surface, words } = from;
      const about = anchorOf(item.id, from);
      const heading = frame.current?.querySelector(`[data-section="${chainSection(about)}"]`)?.querySelector<HTMLElement>("[data-section-heading], [data-fold-toggle]") ?? null;
      openBox(about, rect, surface, words, surface === null ? heading : surface.closest<HTMLElement>("[data-viewer-body]"));
    },
  }));

  // A press outside the box tucks it away, and one outside the open card and its marker closes the card.
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const el = e.target instanceof Element ? e.target : null;
      if (el === null || el.closest("[data-slot='toast']") !== null) return;
      if (state.current.box !== null && el.closest("[data-chain-box]") === null) tuck();
      const n = state.current.card;
      if (n !== null && el.closest(`[data-chain-card="${n}"], [data-chain-marker="${n}"]`) === null) setCard(null);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, []);
  // A settle takes the box away. Its words wait in the drafts, which the settle quotes. The painted words go with the page.
  useEffect(() => {
    if (settled) tuck();
  }, [settled]);
  useEffect(() => () => paint("comment", null), []);

  // ---- where the markers sit ----

  const measure = () => {
    const root = frame.current;
    if (root === null) return;
    const origin = root.getBoundingClientRect();
    const bySection = new Map<SectionId, [ChainN, SelectionAnchor][]>();
    for (const { chain, about } of state.current.marked) {
      const id = chainSection(about);
      bySection.set(id, [...(bySection.get(id) ?? []), [chain.n, about]]);
    }
    const wants = new Map([...bySection].flatMap(([id, abouts]) => wantsIn(root, id, abouts)));
    const tops = stack(
      [...wants].map(([key, want]) => ({ key, top: Math.round(want.top - origin.top), height: MARKER })),
      MARKER_GAP,
    );
    const next = new Map(
      [...tops].map(([n, top]): [ChainN, Spot] => {
        const quote = wants.get(n)?.quote ?? null;
        // A card opens under the words it quotes, or under its marker at the strip's end.
        const card = quote === null ? { top: top + MARKER + CARD_GAP, x: root.clientWidth } : { top: Math.round(quote.bottom - origin.top + CARD_GAP), x: Math.round(quote.left + quote.width / 2 - origin.left) };
        return [n, { top, at: quote === null ? "section" : "quote", card }];
      }),
    );
    setPlaces((before) => (sameSpots(before, next) ? before : next));
  };
  // Every render may move a quote: a fold opened or shut, or the item's words rewritten. A picture that loads or a
  // column that narrows moves them with no render, and the frame's size says so.
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    const root = frame.current;
    if (root === null) return;
    const sizes = new ResizeObserver(measure);
    sizes.observe(root);
    return () => sizes.disconnect();
  }, []);
  // The viewer can take away the place a box sits in. The box is tucked away then.
  useLayoutEffect(() => {
    if (box?.surface != null && !box.surface.isConnected) tuck();
    const next = focusNext.current;
    if (next === null) return;
    const marker = frame.current?.querySelector<HTMLElement>(`[data-chain-marker="${next}"]`);
    if (marker == null) return;
    focusNext.current = null;
    marker.focus({ preventScroll: true });
  });

  const opened = card === null ? undefined : marked.find(({ chain }) => chain.n === card)?.chain;
  const openSpot = card === null ? undefined : places.get(card);
  return (
    <div ref={frame} className="relative grid min-w-0 gap-4 pr-8" data-chain-layer>
      <ChainContext.Provider value={chains}>
        {children}
        {marked.map(({ chain }) => {
          const spot = places.get(chain.n);
          return spot === undefined ? null : <ChainMarker key={chain.n} chain={chain} spot={spot} open={card === chain.n} onToggle={() => toggle(chain.n)} />;
        })}
        {opened !== undefined && openSpot !== undefined && <ChainCard key={opened.n} chain={opened} at={openSpot.card} onClose={closeCard} />}
        {box !== null && !settled && where(<CommentBox key={box.id} open={box} onConfirm={(text) => startFrom(box, text)} onTuck={tuck} />, box.surface)}
      </ChainContext.Provider>
      <p aria-live="polite" className="sr-only" data-no-dive data-chain-live>
        {said.text}
        {said.turn % 2 === 1 ? " " : ""}
      </p>
    </div>
  );
}
