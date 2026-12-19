import { ArrowUp, Check, ChevronDown, ChevronRight, GitCommitHorizontal, History, PenLine, Quote, Reply, Sparkles, X } from "lucide-react";
import { ItemChat } from "./chat/context";
import { createContext, useCallback, useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore, type ComponentProps, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactElement, type ReactNode, type Ref } from "react";
import { Button } from "@/components/ui/button";
import { SubmitKey } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/spinner";
import { Dialog, DialogContent, DialogDescription, DialogHeader } from "@/components/ui/dialog";
import { OverlayPanel } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import { cn } from "cn";
import { CHAIN_STATE_LABEL } from "../core/machines";
import { type AddedSection, type ChainAnchor, type ChainEntry, type ChainN, type ChainView, type DisposableThread, type ItemId, type ItemView, type ReviewId, type ReviewView, type RoundN, type SectionId, type UserAction } from "../core/types";
import { plainProse } from "../core/voice";
import { CommentActions, PendingComment, ComposerActions, composerField, composerSurface, useAccess } from "./feedback/Composer";
import { revealEntry } from "./navigation/positions";
import { adrift, find, focused, isElement, isText, listen } from "./panes/windows";
import { fixPreviewOffset, revealConversation, useComposerPosition, useConversationSpace } from "./feedback/position";
import { DismissClarification } from "./feedback/Clarification";
import { commentLabel } from "./progress/work";
import { entryDetails, replyContext } from "./feedback/evidence";
import type { FixPreview } from "../core/decisions/fixTypes";
import { fixForReply, matchesPreview, returnedWork } from "./navigation/handback";
import { HistoryButton } from "./history/History";
import { opinionKey } from "./feedback/opinion";
import { ReplyQuestion } from "./document/ReplyQuestion";
import { blockingComment, clarificationPair, converse, directFollowUp, leadDiscussion, outcome, privateProblem, seenIn, type CommentIntent } from "./feedback/conversation";
import { FeedbackButton } from "./feedback/Promotion";
import { MarginDialogs } from "./feedback/MarginDialogs";
import { DirectQuestion, OriginLabel, ReplyEvidence, ReplySession } from "./feedback/EvidenceLabel";
import { Learning, LearnTools } from "./learning/Learning";
import type { Api } from "./api";
import { askShortcut, confirmShortcut } from "./navigation/keys";
import { commentDraftsOf } from "./chainDrafts";
import {
  aboutWhole,
  addedLine,
  anchorOf,
  askLine,
  askNote,
  chainLayout,
  chordOf,
  CONFIRM,
  discussButton,
  discussLine,
  discussOn,
  pressWords,
  startedLine,
  chainName,
  chainRoundLine,
  chainSection,
  clockOf,
  commentEntries,
  conversationOf,
  dayOf,
  draftKey,
  entryName,
  entryTag,
  entryWho,
  IN_OPEN_ROUND,
  inOpenRound,
  findQuote,
  foldsInMargin,
  foldsOnRetry,
  indexWords,
  replyNews,
  roundBlocked,
  shiftReport,
  stack,
  type ChainLayout,
  type ChainPlace,
  type Commenting,
  type DraftFor,
  type PageShift,
  type Press,
  type SelectionAnchor,
} from "./chainPage";
import { FromDiff, inView, LineIcon, NO_WORDS, OpenInT3, paint, placeUnder, SectionDives, TONE, useCaret, useLeft, useSeconds, where, type Place } from "./Dives";
import { quoteLine, type PhaseLine } from "./divePage";
import { chainsOnQuestion, opensQuestion, questionAnchor } from "./needsPage";
import { useSay } from "./hooks";
import { LearnIntegration } from "./learning/integration";
import { ChatSender, incomingMessage, outgoingMessage } from "./feedback/ChatSender";
import { AnswerMarkdown } from "./feedback/AnswerReferences";
import { failedTitle, NEWS_MS, type Notice } from "./notice";
import { PageSection, Prose, Section } from "./page";
import { plainHeading } from "./sections";
import { RetryButton } from "./Rounds";
import { CHAIN_LOOK, ChainStateTag, Tag, TONE_TEXT } from "./status";
import type { Act } from "./Threads";

/** The height of a marker, an `icon-xs` button, which the strip stacks them by. */
const MARKER = 24;
const MARKER_GAP = 4;
/** The gap between two chains stacked in the margin, and the gap between the page's edge and the margin. */
const MARGIN_GAP = 8;
const MARGIN_INSET = 16;
/** The gap between the words a card quotes, or its marker, and the card under them. */
const CARD_GAP = 6;

/** Why the server refused a box's words: what failed, as a notice's title, and the server's reason. */
type Refusal = { readonly title: string; readonly why: string };

/** Where a box's words stand with the server: on their way, or refused. A box with neither has no entry. */
type Sent = { readonly kind: "sending" } | { readonly kind: "refused"; readonly refusal: Refusal };

/** The notice that says words were refused where no box shows the reason, and quotes the words, which wait in their box. */
const refusedNotice = (refusal: Refusal, text: string): Notice => ({ title: refusal.title, detail: `${refusal.why}
${text}` });

/** What the page's parts ask of the chain layer. */
type Submission = Press | CommentIntent;
type Chains = {
  readonly inComments?: (chain: ChainView) => boolean;
  readonly openPrompt?: (question: string) => void;
  readonly returned: ReturnType<typeof returnedWork>;
  readonly host: ChainHost;
  /** True on a settled review, whose chains are read and take nothing. */
  readonly settled: boolean;
  /** The words left in each box of the review, by `draftKey`. */
  readonly drafts: Map<string, string>;
  /**
   * Where the words of each box stand with the server, by `draftKey`. The page keeps it, not the box, so a box drawn
   * anew for words on their way takes no second send, and one drawn anew for words the server refused shows why.
   */
  readonly sent: ReadonlyMap<string, Sent>;
  readonly setSent: (key: string, to: Sent | null) => void;
  /**
   * Counts a box drawn for a draft key until the cleanup it answers runs, so a send that lands once no box shows its
   * words can say a refusal in a notice. `drawn` says whether any box shows them now.
   */
  readonly draw: (key: string) => () => void;
  readonly drawn: (key: string) => boolean;
  readonly showNotice: (notice: Notice) => void;
  /** Each of these answers why the server refused the words, or null once it has them. */
  readonly start: (about: ChainAnchor, text: string, as: Submission) => Promise<Refusal | null>;
  readonly add: (n: ChainN, text: string, as: Submission) => Promise<Refusal | null>;
  readonly approve: (n: ChainN) => Promise<boolean>;
  /**
   * Sends a round that was not sent, stopped, failed or was lost again, unless `retryBlocked` says why it can't go, from
   * chain `n`'s card.
   */
  readonly retry: (round: RoundN, n: ChainN) => Promise<boolean>;
  readonly retryBlocked: string | null;
  /** Sends a chain's Ask that was not sent, stopped, failed or was lost again. */
  readonly retryAsk: (n: ChainN) => Promise<boolean>;
  /** Starts a chain's disposable thread again on the chain so far, after a start that failed. */
  readonly retryDiscuss: (n: ChainN) => Promise<boolean>;
  readonly openItem: (item: ItemId) => void;
};

const ChainContext = createContext<Chains | null>(null);

export function useOpenPrompt() {
  return useContext(ChainContext)?.openPrompt;
}

/** What a page that draws chains hands the actions they share: the review, how to act on it, what a screen reader is told, and how the page lays chains out now. */
type ChainHost = {
  /** A link into a resolved conversation must reveal its entries before focus moves. */
  readonly asked?: ChainN | null;
  readonly api: Api;
  readonly review: ReviewView;
  readonly act: Act;
  readonly sends: Pick<Chains, "sent" | "setSent" | "draw" | "drawn">;
  readonly showNotice: (notice: Notice) => void;
  /** Sends an action and answers why the server refused it, or null. It raises no notice, since the box shows the reason. */
  readonly tell: (action: UserAction) => Promise<string | null>;
  readonly refresh: () => void;
  readonly say: (text: string) => void;
  readonly layout: () => ChainLayout;
  readonly openItem: (item: ItemId) => void;
  readonly showComment?: (n: ChainN) => void;
  /** The added sections of the item the page shows, which name a section its agent added. Null on the overview. */
  readonly sections: readonly AddedSection[] | null;
  readonly story?: ItemView["content"]["story"];
};

/** Starts a chain with a comment, an Ask or a discussion, and answers why the server refused it, or the chain's number. */
async function beginChain(host: ChainHost, about: ChainAnchor, text: string, as: Submission): Promise<{ readonly refused: Refusal } | { readonly chain: ChainN }> {
  if (typeof as !== "string") return converse(host, about, text, as);
  const result = await host.api[pressWords(as).starts](host.review.review.id, { about, text });
  if (!result.ok) return { refused: { title: failedTitle(pressWords(as).start), why: result.error.message } };
  host.say(startedLine(as, about.kind === "section" || about.kind === "diff" ? plainHeading(chainSection(about), host.sections, host.story) : null, host.layout()));
  host.refresh();
  return { chain: result.data.chain };
}

/**
 * What a chain's boxes and buttons do, the same on an item's page and on the overview. The item's layer adds where the
 * focus goes when a card in the margin folds.
 */
function chainActions(host: ChainHost): Chains {
  const { review, act, tell, say } = host;
  return {
    host,
    settled: review.review.settledAt !== null,
    returned: returnedWork(review),
    drafts: commentDraftsOf(review.review.id),
    ...host.sends,
    showNotice: host.showNotice,
    start: async (about, text, as) => {
      const done = await beginChain(host, about, text, as);
      return "refused" in done ? done.refused : null;
    },
    add: async (n, text, as) => {
      if (typeof as !== "string") {
        const done = await converse(host, n, text, as);
        return "refused" in done ? done.refused : null;
      }
      const action: UserAction = { kind: pressWords(as).action, chain: n, text };
      const why = await tell(action);
      if (why !== null) return { title: failedTitle(action), why };
      say(addedLine(as, text));
      return null;
    },
    approve: async (n) => {
      const done = await act({ kind: "approve_chain", chain: n });
      if (done) say(review.privateRuntime || review.ownership === "peer" ? "Conversation resolved." : "Comment approved.");
      return done;
    },
    retry: (round) => act({ kind: "retry_round", round }),
    retryBlocked: roundBlocked(review.review.tip, review.tipCheckout),
    retryAsk: (n) => act({ kind: "retry_ask", chain: n }),
    retryDiscuss: async (n) => {
      const done = await act({ kind: "discuss_chain", chain: n, text: "" });
      if (done) say(addedLine("discuss", ""));
      return done;
    },
    openItem: host.openItem,
  };
}

/** Where each box's words stand with the server, for one review, and what redraws once that changes. */
type Sends = { all: ReadonlyMap<string, Sent>; readonly listeners: Set<() => void>; readonly boxes: Map<string, number> };
const SENDS = new Map<ReviewId, Sends>();
const sendsOf = (review: ReviewId): Sends => {
  const known = SENDS.get(review);
  if (known !== undefined) return known;
  const made: Sends = { all: new Map(), listeners: new Set(), boxes: new Map() };
  SENDS.set(review, made);
  return made;
};

/**
 * The window's record of where each box's words stand with the server, for one review, which `Chains.sent` reads. It
 * lives as long as the window, as the drafts do, so a box drawn again on another visit to its item, or after the panel
 * opened or closed, takes no second send of words still on their way and still shows why the server refused them.
 */
function useSends(review: ReviewId): Pick<Chains, "sent" | "setSent" | "draw" | "drawn"> {
  const sends = sendsOf(review);
  const sent = useSyncExternalStore(
    useCallback(
      (redraw: () => void) => {
        sends.listeners.add(redraw);
        return () => sends.listeners.delete(redraw);
      },
      [sends],
    ),
    () => sends.all,
  );
  const setSent = useCallback(
    (key: string, to: Sent | null) => {
      const next = new Map(sends.all);
      if (to === null) next.delete(key);
      else next.set(key, to);
      sends.all = next;
      for (const redraw of sends.listeners) redraw();
    },
    [sends],
  );
  const draw = useCallback(
    (key: string) => {
      sends.boxes.set(key, (sends.boxes.get(key) ?? 0) + 1);
      return () => {
        const left = (sends.boxes.get(key) ?? 1) - 1;
        if (left > 0) sends.boxes.set(key, left);
        else sends.boxes.delete(key);
      };
    },
    [sends],
  );
  const drawn = useCallback((key: string) => sends.boxes.has(key), [sends]);
  return { sent, setSent, draw, drawn };
}

// ---- the user's words ----

/** What the box at the foot of Comments says beside its buttons: what its two confirms do, or that its words are on their way. */
const BOX_HINT = "Ask is answered here. Request change joins the open round.";
const BOX_SENDING = "Sending your words";

/**
 * A box for the user's words and its two confirm buttons, Ask and Request change, with Discuss in T3 at the left, a
 * quieter button with no chord. The words are kept for the review as the user types, so a box tucked away or left on
 * another item opens with them again. A press the server refuses leaves them in the box under the reason. All three
 * buttons and the box are off while any press is on its way, since two posts make two chains. The page keeps where the
 * words stand (`Chains.sent`), so a box drawn anew for the same words is off too, or shows the reason, and words the
 * server took leave the box empty wherever it is drawn by then. Discuss in T3 works on a chain's empty box too, and
 * starts its thread on the chain so far.
 */
function WordsBox({
  draft,
  confirm,
  label,
  placeholder,
  footer = false,
  chips = true,
  boxRef,
  grows = false,
  thread = null,
  conversation = false,
  reveal = false,
  hint = null,
  describedBy,
  onEscape,
}: {
  draft: DraftFor;
  confirm: (text: string, as: Submission) => Promise<Refusal | null>;
  label: string;
  placeholder: string;
  /** A box over the page has its buttons in a footer. Its tuck or close button names Esc, so the footer has no hint beside the two chords. */
  footer?: boolean;
  /**
   * Whether each button shows its chord in a chip before it. A card in the margin is too narrow for both chips and both
   * buttons on one row, so it leaves them out, and each button names its chord in its hint instead.
   */
  chips?: boolean;
  boxRef?: Ref<HTMLTextAreaElement>;
  /** A chain's box for next words starts one line tall, and grows once it has the focus or holds words. */
  grows?: boolean;
  /** The chain's disposable thread, which Discuss in T3 reads and waits on, or null for a box that starts a chain. */
  thread?: DisposableThread["kind"] | null;
  /**
   * The box at the foot of Comments, which draws its words at the page's body size inside the frame Comments gives it,
   * with a full-width line above the actions explaining the two confirms or showing that a send is underway.
   */
  conversation?: boolean;
  /**
   * The box under a question of Needs you, which starts one line tall and shows its buttons and its line only once it has
   * the focus or holds words, so a card of questions reads as the questions until the user answers one.
   */
  reveal?: boolean;
  /** A line over the buttons that says what the confirms do, which reads "Sending your words" while they are on their way. */
  hint?: string | null;
  /** The element that says what the words answer, such as the question over the box. */
  describedBy?: string;
  /** Esc in the box, which leaves it with its words kept and goes no further, so the viewer stays open. */
  onEscape?: () => void;
}) {
  const chains = useContext(ChainContext);
  const key = draftKey(draft);
  const line = useId();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const words = useRef<HTMLTextAreaElement | null>(null);
  useComposerPosition(words, key);
  const [inside, setInside] = useState(false);
  const [access, select] = useAccess(chains?.drafts, key);
  const [seen] = useState(() => chains ? seenIn(chains.host.review) : undefined);
  if (chains === null) return null;
  const text = chains.drafts.get(key) ?? "";
  const sent = chains.sent.get(key);
  const sending = sent?.kind === "sending";
  const refused = sent?.kind === "refused" ? `${sent.refusal.title}. ${sent.refusal.why}` : null;
  const { review } = chains.host;
  const privateMode = review.privateRuntime || review.ownership === "peer";
  const existing = draft.kind === "chain"
    ? review.chains.find((c) => c.n === draft.n) ?? review.itemChains.find((c) => c.n === draft.n)
    : undefined;
  // Keep the reply path for clarifications and previously saved private conversations.
  const pendingOnly = review.privateRuntime && review.ownership !== "peer" &&
    (!existing || existing.entries.some(entry => entry.kind === "request"));
  const pending = privateMode && existing ? clarificationPair(existing) : undefined;
  const said = !sending && text.trim() !== "";
  const can: Record<Press, boolean> = { ask: said, request: said, discuss: !sending && discussOn(text, thread) };
  const write = (next: string) => {
    if (next === "") {
      chains.drafts.delete(key);
      if (access === "change") select("auto");
    }
    else chains.drafts.set(key, next);
    // A refusal said why the words before these were not taken, so changing them takes it away. A send on its way stays.
    if (chains.sent.get(key)?.kind === "refused") chains.setSent(key, null);
    redraw();
  };
  const hold = (el: HTMLTextAreaElement | null) => {
    words.current = el;
    if (typeof boxRef === "function") boxRef(el);
    else if (boxRef != null) boxRef.current = el;
  };
  const send = async (as: Submission) => {
    if (typeof as === "string" ? !can[as] : !said) return;
    // The button is about to switch off, so the caret goes to the box rather than fall to the page, where Esc would miss it.
    words.current?.focus({ preventScroll: true });
    chains.setSent(key, { kind: "sending" });
    const refusal = await confirm(text.trim(), typeof as === "string" ? as : { ...as, seen: "quote" in draft ? seen : seenIn(review) });
    if (!refusal && privateMode) select("auto");
    // The words go from the drafts before the page draws again, so whichever box shows them by then is empty.
    if (refusal === null) chains.drafts.delete(key);
    chains.setSent(key, refusal === null ? null : { kind: "refused", refusal });
  };
  const keyed = (as: "ask" | "request", label: string, button: ReactElement) =>
    chips ? (
      <SubmitKey shortcut={conversation ? (as === "ask" ? askShortcut : confirmShortcut) : CONFIRM[as].chord} disabled={!conversation && !can[as]}>
        {button}
      </SubmitKey>
    ) : (
      <Hint label={label} shortcut={CONFIRM[as].chord} side="top">
        {button}
      </Hint>
    );
  const { label: discussLabel, hint: again } = discussButton(thread);
  // The one button a chain's empty box leaves on. A press that took the focus from the box would shrink it to one line
  // and move the button out from under the pointer before the click, so the focus stays in the box.
  const buttonSize = chips ? "default" : "xs";
  const discussing = (
    <Button variant="ghost" size={buttonSize} disabled={!can.discuss} onMouseDown={(e: MouseEvent) => e.preventDefault()} onClick={() => void send("discuss")} data-chain-discuss>
      {discussLabel}
    </Button>
  );
  const discuss =
    again === null ? (
      discussing
    ) : (
      <Hint label={again} side="top">
        {discussing}
      </Hint>
    );
  const buttons = (
    <>
      {keyed(
        "ask",
        "Ask",
        <Button variant="outline" size={buttonSize} disabled={!can.ask} aria-keyshortcuts={CONFIRM.ask.keys} onClick={() => void send("ask")} data-chain-ask>
          {conversation && <ArrowUp aria-hidden />}Ask
        </Button>,
      )}
      {keyed(
        "request",
        "Request change",
        <Button variant="accent" size={buttonSize} disabled={!can.request} aria-keyshortcuts={CONFIRM.request.keys} onClick={() => void send("request")} data-chain-confirm>
          Request change
        </Button>,
      )}
    </>
  );
  const hintLine = hint ?? (conversation ? BOX_HINT : null);
  const shown = !reveal || inside || text !== "" || sent !== undefined;
  const described = [describedBy, pending?.reply ? line + "-clarification" : undefined, privateMode ? (shown ? line : undefined) : hintLine === null ? undefined : line].filter((id) => id !== undefined).join(" ") || undefined;
  const body = (
    <>
      <div className="grid min-w-0 gap-1.5">
        {refused !== null && (
          <p role="alert" className="text-xs text-danger wrap-anywhere" data-chain-reason>
            {refused}
          </p>
        )}
        {pending?.reply && <blockquote id={line + "-clarification"} className={cn("max-h-shot overflow-auto text-xs wrap-anywhere",
          !conversation && existing?.entries.at(-1)?.seq === pending.seq && "sr-only")} data-replying-to={pending.seq}>
          <span className="font-medium text-warning">Reply to clarification · </span><Prose text={pending.reply.text} />
        </blockquote>}
        <Textarea
          ref={hold}
          value={text}
          onChange={(e) => write(e.target.value)}
          onKeyDown={(e) => {
            const as = chordOf(e);
            if (as === null || e.nativeEvent.isComposing || e.repeat) return;
            e.preventDefault();
            if (pendingOnly) { if (as === "request") void send({ access: "change", now: false }); }
            else if (privateMode) void send({ access: as === "ask" ? "read-only" : access, now: as !== "ask" && directFollowUp(existing) });
            else void send(as);
          }}
          placeholder={pending ? "What should happen?" : pendingOnly && draft.kind !== "chain" && !(draft.kind === "section" && draft.section === "needs") ? "Describe a change for the writer…" : placeholder}
          aria-label={pending ? "Reply to clarification" : label}
          rows={grows || privateMode || conversation ? 1 : 2}
          readOnly={sending}
          aria-busy={sending || undefined}
          aria-describedby={described}
          className={cn(composerField, "max-h-shot overflow-y-auto", sending && "text-fg-muted",
            grows && !privateMode && "min-h-0 not-placeholder-shown:min-h-16 focus:min-h-16",
            (privateMode || conversation) && "min-h-8")}
          data-chain-words
        />
      </div>
      {pendingOnly ? shown && (
        <PendingComment id={line} text={text} sending={sending} conversation={existing}
          add={() => void send({ access: "change", now: false })} />
      ) : privateMode ? (
        shown && <CommentActions shortcuts review={review} access={access} select={select} text={text} conversation={existing} sending={sending} send={send} id={line} />
      ) : (
        <div className={cn("grid min-w-0 gap-1.5", !shown && "hidden")}
          data-slot={footer ? "popover-footer" : undefined} data-box-buttons>
          {hintLine !== null && (
            <p id={line} className="flex min-w-0 items-center gap-1.5 text-xs text-fg-muted" {...(conversation ? { "data-comments-hint": "" } : { "data-box-hint": "" })}>
              {sending && <Spinner aria-hidden className="size-3.5 shrink-0" />}
              {sending ? BOX_SENDING : hintLine}
            </p>
          )}
          <ComposerActions lead={discuss}>{buttons}</ComposerActions>
        </div>
      )}
    </>
  );
  if (!reveal) return conversation ? body : <div className={composerSurface} data-comment-composer>{body}</div>;
  return (
    <div
      className={composerSurface}
      onFocus={() => setInside(true)}
      onBlur={(e) => {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setInside(false);
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || onEscape === undefined) return;
        e.stopPropagation();
        e.preventDefault();
        onEscape();
      }}
      data-comment-composer
      data-box-open={shown || undefined}
    >
      {body}
    </div>
  );
}

/** Escape in a box or a card tucks it away or closes it, and goes no further, so the viewer beside the page stays open. */
const onEscape = (close: () => void) => (e: KeyboardEvent<HTMLElement>) => {
  if (e.key !== "Escape" || !e.currentTarget.contains(e.target as Node)) return;
  e.stopPropagation();
  close();
};

/** The comment box that is open: what its chain would be about, where it sits, and what takes the focus back once it is tucked away. */
type Box = { readonly id: number; readonly about: SelectionAnchor; readonly at: Place; readonly surface: HTMLElement | null; readonly back: HTMLElement | null };

/**
 * The box a comment starts in, at the selection it quotes. It is a dialog that is not modal, named Comment and
 * described by the quote. Esc, the tuck button and a press outside tuck it away, and its words wait.
 */
function CommentBox({ open, onConfirm, onTuck }: { open: Box; onConfirm: (text: string, as: Submission) => Promise<Refusal | null>; onTuck: () => void }) {
  const id = useId();
  const [heading, quote] = [`${id}-heading`, `${id}-quote`];
  const { ref: panel, left, maxWidth } = useLeft(open.at.x, 0);
  const review = useContext(ChainContext)?.host.review;
  useConversationSpace(panel, open.at.top, left !== null && !open.surface && !!(review?.privateRuntime || review?.ownership === "peer"));
  const box = useRef<HTMLTextAreaElement>(null);
  useCaret(box, left !== null, "[data-chain-box]");
  return (
    <OverlayPanel
      ref={panel}
      size="lg"
      role="dialog"
      aria-modal="false"
      aria-labelledby={heading}
      aria-describedby={quote}
      style={{ maxWidth, top: open.at.top, left: left ?? 0, visibility: left === null ? "hidden" : undefined }}
      onKeyDown={onEscape(onTuck)}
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
      <p id={quote} className="line-clamp-2 min-w-0 text-xs text-fg-muted wrap-anywhere" data-chain-quote>
        {open.about.kind === "diff" ? open.about.quote : <Prose text={open.about.quote} />}
      </p>
      <WordsBox draft={open.about} confirm={onConfirm} label="Your comment" placeholder="Ask about it, or say what should change" footer boxRef={box} />
    </OverlayPanel>
  );
}

// ---- a chain ----

/**
 * Moves the caret to the box of the chain `from` sits in, for a button that goes once it has done its work. A chain in
 * the conversation under Comments has no box of its own, so the focus goes to its Reply, or to the chain on a settled review.
 */
function focusChainBox(from: Element | null) {
  const card = from?.closest<HTMLElement>("[data-chain-card]");
  (card?.querySelector<HTMLElement>("[data-chain-words], [data-chain-reply]") ?? card)?.focus({ preventScroll: true });
}

/** A route opens the same reply composer as the inline button. Wait for workspace
 * scroll restoration before bringing the caret into view. This never submits. */
function focusClarification(card: HTMLElement) {
  const reply = card.querySelector<HTMLButtonElement>("[data-clarification-reply]");
  if (!reply) return false;
  requestAnimationFrame(() => { if (reply.isConnected) reply.click(); });
  return true;
}

/** A chain's state, its heading and Approve, which resolves it. A settled review offers no Approve. */
function ChainHead({ chain, heading, children, onReply }: { chain: ChainView; heading: ReactNode; children?: ReactNode; onReply?: () => void }) {
  const chains = useContext(ChainContext);
  const [approving, setApproving] = useState(false);
  if (chains === null) return null;
  const privateMode = chains.host.review.privateRuntime || chains.host.review.ownership === "peer";
  const pending = privateMode && clarificationPair(chain);
  const work = chains.returned.get(chain.n);
  const canAccept = fixForReply(chains.host.review, chain, work);
  // Group the decision with Reply when the footer belongs to this exact fix.
  // A later side question must leave the decision with the writer's original entry.
  const inComments = chains.inComments?.(chain) ?? aboutWhole(chain.anchor);
  const fixHere = canAccept && inComments && work?.request.replySeq === chain.entries.at(-1)?.seq;
  const replyFirst = privateMode && inComments;
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-1.5", pending && "w-full")}>
      {fixHere ? <FixDecision chains={chains} chain={chain} /> : privateMode ? <PrivateStatus chain={chain} compact={canAccept || inOpenRound(chain)} /> : <ChainStateTag state={chain.state} />}
      {heading}
      {!chains.settled && pending && <>
        <Button size="xs" variant="accent" data-chain-reply data-clarification-reply={pending.seq}
          onClick={(e) => {
            if (onReply) return onReply();
            const card = e.currentTarget.closest("[data-chain-card]");
            const box = card?.querySelector<HTMLElement>("[data-chain-words]");
            box?.focus({ preventScroll: true });
            requestAnimationFrame(() => {
              if (box && box === focused(box)) card?.scrollIntoView({ block: "end" });
            });
          }}>Reply</Button>
        <DismissClarification key={pending.seq} chain={chain} resolve={() => chains.approve(chain.n)} />
      </>}
      {replyFirst && children}
      {!chains.settled && !pending && chain.state !== "approved" && (
        <Button
          size="xs"
          variant={privateMode ? "ghost" : "outline"}
          disabled={approving}
          aria-label={canAccept ? "Resolve only this conversation without accepting the fix" : `${privateMode ? "Resolve" : "Approve"} ${chainName(chain)}`}
          onClick={(e) => {
            focusChainBox(e.currentTarget);
            setApproving(true);
            void chains.approve(chain.n).then(() => setApproving(false));
          }}
          data-chain-approve
        >
          <Check aria-hidden />
          {canAccept ? "Resolve only" : privateMode ? "Resolve" : "Approve"}
        </Button>
      )}
      {fixHere ? <PrivateStatus chain={chain} compact /> : !replyFirst && children}
    </div>
  );
}

/** What a chain or a dive whose section the page no longer draws says, at the top of Comments. */
const GONE = "The section this was about is no longer on the page.";

/** Says a chain's section is no longer on the page, so the chain sits at the top of Comments. */
function GoneLine({ gone }: { gone: boolean }) {
  return gone ? (
    <p className="text-xs text-fg-muted" data-chain-gone>
      {GONE}
    </p>
  ) : null;
}

/** Why an open chain's round ended, with Retry, which a settled review leaves out. Nothing while its round runs. */
function RoundLine({ chain }: { chain: ChainView }) {
  const chains = useContext(ChainContext);
  const row = useRef<HTMLDivElement>(null);
  const line = chainRoundLine(chain);
  const round = chain.round;
  if (chains === null || line === null || round === null) return null;
  return (
    <div ref={row} className="flex min-w-0 items-start gap-2" data-chain-round={round.status.kind}>
      <p className="min-w-0 flex-1 text-xs text-fg-muted wrap-anywhere" data-chain-round-line>
        {chains.host.review.privateRuntime || chains.host.review.ownership === "peer"
          ? round.status.kind === "unsent" ? "Change request wasn’t sent. " + privateProblem(round.status.error) : "Work ended before a reply arrived."
          : line}
      </p>
      {!chains.settled && chains.host.review.ownership !== "peer" && (
        <RetryButton
          name={`round ${round.n}`}
          blocked={chains.retryBlocked}
          retry={() => {
            focusChainBox(row.current);
            return chains.retry(round.n, chain.n);
          }}
          data-chain-retry
        />
      )}
    </div>
  );
}

/**
 * What a chain's Asks are doing, as a dive's row says it: being answered with a clock, waiting on the user in T3 with
 * Open in T3, or at rest with the reason and Retry, which a settled review leaves out. Nothing once every Ask is answered.
 */
function AskLine({ chain }: { chain: ChainView }) {
  const chains = useContext(ChainContext);
  const now = useSeconds(chain.ask?.status.kind === "working");
  const line = chains === null ? null : askLine(chain, now, chains.settled);
  if (chains === null || chain.ask === null || line === null) return null;
  const privateText: Partial<Record<typeof chain.ask.status.kind, string>> = {
    sending: "Sending your private question…",
    blocked: "Your question needs input. Check Activity.",
    lost: "The answer is unavailable. Retry to ask again.",
    failed: "The assistant couldn’t answer. Try again.",
    stopped: "Work stopped before an answer arrived.",
    unsent: chain.ask.status.kind === "unsent" ? chain.ask.status.error : "",
  };
  const privateMode = chains.host.review.privateRuntime || chains.host.review.ownership === "peer";
  const message = privateMode ? privateProblem(privateText[chain.ask.status.kind] ?? line.text) : line.text;
  return (
    <StatusLine
      of="ask"
      status={chain.ask.status.kind}
      line={chain.ask.problem ? { ...line, text: privateMode ? privateProblem(chain.ask.problem) : chain.ask.problem, tone: "danger" } : { ...line, text: message }}
      name={`question in the ${chainName(chain)}`}
      link={line.open && !privateMode ? chain.ask.link : null}
      retry={line.retry ? () => chains.retryAsk(chain.n) : null}
    />
  );
}

/**
 * What a chain's disposable thread is doing: starting, started with Open in T3 once T3 gave its link, or failed with
 * the reason and Retry, which a settled review leaves out. Nothing for a chain with none.
 */
function DiscussLine({ chain }: { chain: ChainView }) {
  const chains = useContext(ChainContext);
  const line = chains === null ? null : discussLine(chain.discuss, chains.settled);
  if (chains === null || line === null || chains.host.review.privateRuntime || chains.host.review.ownership === "peer") return null;
  return (
    <StatusLine
      of="discuss"
      status={chain.discuss.kind}
      line={line}
      name={`thread discussing the ${chainName(chain)}`}
      link={line.link}
      retry={line.retry ? () => chains.retryDiscuss(chain.n) : null}
    />
  );
}

/**
 * One line under a chain's header for its Ask or its disposable thread, as a dive's row words its phase: the line and
 * its clock, Open in T3 for a `link`, and Retry, which moves the caret to the chain's box first.
 */
function StatusLine({ of, status, line, name, link, retry }: { of: "ask" | "discuss"; status: string; line: PhaseLine; name: string; link: string | null; retry: (() => Promise<boolean>) | null }) {
  const row = useRef<HTMLDivElement>(null);
  const data = (part: string) => ({ [`data-chain-${of}-${part}`]: true });
  return (
    <div ref={row} className="flex min-w-0 items-start gap-2" {...{ [`data-chain-${of}-status`]: status }}>
      <p className="flex min-w-0 flex-1 items-start gap-2 text-xs">
        <LineIcon line={line} />
        <span className="min-w-0 wrap-anywhere">
          <span className={TONE[line.tone]} {...data("line")}>
            {line.text}
          </span>
          {line.clock !== null && (
            <span className="text-fg-muted tabular-nums" {...data("clock")}>
              {" · "}
              {line.clock}
            </span>
          )}
        </span>
      </p>
      {link !== null && <OpenInT3 link={link} name={name} {...data("open")} />}
      {retry !== null && (
        <RetryButton
          name={name}
          retry={() => {
            focusChainBox(row.current);
            return retry();
          }}
          {...data("retry")}
        />
      )}
    </div>
  );
}

function Face({ by, flush = false }: { by: "author" | "ask"; flush?: boolean }) {
  const Icon = by === "author" ? PenLine : Sparkles;
  return (
    <span aria-hidden className={cn("grid size-7 shrink-0 place-items-center rounded-full bg-muted text-fg-muted", !flush && "mt-6")}>
      <Icon className="size-3.5" />
    </span>
  );
}

/** Reviewing a fix is separate from resolving the conversation. The preview
 * covers the whole chain, including any earlier attempts on this branch. */
function FixDecision({ chains, chain }: { chains: Chains; chain: ChainView }) {
  const { api, review, refresh, tell, say } = chains.host;
  const [preview, setPreview] = useState<FixPreview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const work = chains.returned.get(chain.n);
  const decision = useRef<HTMLDivElement>(null);
  const startedAt = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const panel = decision.current;
    const pane = panel?.closest<HTMLElement>("[data-page-scroll]");
    if (!preview || !pane || !panel || focused(panel) !== panel ||
      pane.scrollTop !== startedAt.current || !panel.querySelector("[data-accept-fix]")) return;
    const reply = panel.closest("[role=log]")?.querySelector(`[data-chain-seq="${chain.n}-${work?.request.replySeq}"]`);
    pane.scrollTop += fixPreviewOffset(pane.getBoundingClientRect(), panel.getBoundingClientRect(), reply?.getBoundingClientRect());
  }, [preview]);
  if (!work || !fixForReply(review, chain, work)) return null;
  const current = preview && matchesPreview(review, chain, preview, work);
  const blocker = current ? blockingComment(preview, review) : undefined;
  const latest = current ? preview.later?.at(-1) : undefined;
  const pathInReview = (path: string) => review.files.some(file => file.path === path);
  const historyPath = latest?.files.find(pathInReview) ?? preview?.commits.flatMap(c => c.files).find(pathInReview);
  const inspect = async () => {
    const panel = decision.current;
    panel?.focus({ preventScroll: true });
    startedAt.current = panel?.closest("[data-page-scroll]")?.scrollTop;
    setBusy(true);
    setError("");
    const result = await api.fixPreview(review.review.id, chain.n);
    if (result.ok) setPreview(result.data);
    else setError(result.error.message);
    setBusy(false);
  };
  const accept = async () => {
    if (!current || busy) return;
    setBusy(true);
    const problem = await tell({ kind: "approve_chain", chain: chain.n, fix: preview.token });
    if (problem) {
      setError(problem);
      refresh();
    } else say("Fix accepted. Conversation resolved.");
    setPreview(null);
    setBusy(false);
  };
  return <div ref={decision} tabIndex={-1} role="group" aria-label={"Fix for " + commentLabel(work.request)}
    className="grid min-w-0 max-w-full gap-1.5 rounded-sm text-sm wrap-anywhere outline-none focus-visible:ring-2 focus-visible:ring-ring" data-fix-decision={chain.n}>
    {!current && <Button type="button" size="xs" variant="accent" data-preview-fix disabled={busy}
      className="justify-self-start" onClick={() => void inspect()}>{busy ? "Checking…" : "Review fix"}</Button>}
    {error && <p role="alert" className="text-danger">{error}</p>}
    {preview && !current && <p role="status" className="text-warning">The comparison changed. Check the latest fix before accepting.</p>}
    {current && <>
      <p className="font-medium">Changes for {commentLabel(work.request)}</p>
      <ul className="grid min-w-0 gap-1">
        {preview.commits.map(commit => {
          const path = commit.files.find(pathInReview) ?? commit.files[0];
          return <li key={commit.sha} className="min-w-0" data-fix-commit={commit.sha}>
            {commit.subject}
            {path && <HistoryButton label="View patch" path={path} commit={commit.sha} api={api} review={review.review.id} onSaved={refresh} />}
            <p className="font-mono text-xs text-fg-muted">{commit.files.join(", ")}</p>
          </li>;
        })}
      </ul>
      {latest && <div className="grid min-w-0 gap-1" data-fix-later>
        <p className="font-medium text-warning">Code changed again after this fix</p>
        <p>{latest.subject}</p>
        <details className="min-w-0 text-xs text-fg-muted">
          <summary className="cursor-pointer rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring">
            Later changes · {preview.later?.length}
          </summary>
          {preview.later?.map(commit => <div key={commit.sha} className="grid min-w-0 gap-0.5 py-1">
            <span>{commit.subject} · <span className="font-mono">{commit.sha}</span></span>
            {commit.files.map(path => <span key={path} className="font-mono">{path}</span>)}
          </div>)}
        </details>
      </div>}
      {historyPath && <div className="flex min-w-0 flex-wrap items-center gap-x-1 text-xs text-fg-muted">
        <HistoryButton label="File history" path={historyPath} api={api} review={review.review.id} onSaved={refresh} />
        {preview.commits.some(commit => commit.files.length > 1) && <span className="font-mono">{historyPath}</span>}
      </div>}
      <p data-fix-restore={preview.restore.kind} className="text-xs text-fg-muted">
        {preview.restore.kind === "restore"
          ? "Accepting resolves this conversation and restores your previous item approval if the checks still pass."
          : "Accepting resolves this conversation only. " + preview.restore.reason}
      </p>
      {blocker && chains.host.showComment && <Button type="button" variant="ghost" size="choice" data-open-blocker={blocker.n}
        onClick={() => chains.host.showComment?.(blocker.n)}>
        <Reply aria-hidden />
        <Truncate>{`Open Comment ${blocker.n} · ${blocker.entries.findLast(e => e.kind !== "reply")?.text ?? "View conversation"}`}</Truncate>
      </Button>}
      <div className="flex flex-wrap gap-1.5">
        <Button type="button" size="xs" variant="accent" disabled={busy} data-accept-fix onClick={() => void accept()}>
          <Check aria-hidden />Accept fix
        </Button>
        <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => {
          setPreview(null);
          requestAnimationFrame(() => decision.current?.querySelector<HTMLElement>("[data-preview-fix]")?.focus());
        }}>Cancel</Button>
      </div>
    </>}
  </div>;
}

/**
 * One entry of a chain, as the conversation under Comments and a chain's card both draw it. The user's words sit on the
 * right in a bubble washed with the accent, and an agent's reply on the left beside its face. A head over the bubble
 * names who, the kind of words the user wrote, an author's round, and the time. A screen reader hears who wrote it and
 * when, not which side it sits on. `answers` is the entry of its chain it follows, named in one line at the bubble's top,
 * and `quote` what the chain quotes, inside its first bubble. An agent's reply is drawn from the Markdown subset, and the
 * user's words support inline code.
 */
function Entry({ chain, entry, note = null, answers = null, quote = null, round = null }: { chain: ChainView; entry: ChainEntry; note?: string | null; answers?: ChainEntry | null; quote?: ReactNode; round?: RoundN | null }) {
  const chains = useContext(ChainContext);
  const peer = chains?.host.review.ownership === "peer";
  const privateMode = peer || chains?.host.review.privateRuntime;
  const mine = entry.kind !== "reply";
  const incoming = privateMode && !mine;
  const details = privateMode && chains ? entryDetails(chains.host.review, chain, entry) : undefined;
  const inline = privateMode && !(chains?.inComments?.(chain) ?? aboutWhole(chain.anchor));
  // In the main transcript a single adjacent request is already in view.
  // Keep the quote when another entry intervenes, including another chain.
  const target = details?.targets.length === 1 ? details.targets[0] : undefined;
  const adjacent = !inline && target && "chain" in target && target.seq === entry.seq - 1
    ? chain.entries.find(e => e.seq === target.seq && e.kind === "request") : undefined;
  const direct = answers === null ? details?.direct ?? adjacent : undefined;
  const questions = direct ? [] : details?.targets ?? [];
  // A rail card belongs to one comment. Name the comment at the top
  // and keep the entry number with its exact quote.
  const linkedWriter = inline && entry.kind === "reply" && entry.by.kind === "author" && questions.length > 0;
  const name = details?.label ?? entryName(entry);
  const identity = chains && opinionKey(chains.host.review.review.id, chain.n, entry.seq, entry.at);
  const tag = privateMode ? null : entryTag(entry);
  const simple = privateMode && mine && entry.kind !== "request" && !note;
  const clock = clockOf(entry.at);
  return (
    <div className={cn("flex min-w-0 items-start gap-3 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring", privateMode && mine && ["ml-auto w-fit", inline ? "max-w-full" : "max-w-bubble"], mine && "flex-row-reverse")} data-chain-entry={entry.kind} tabIndex={-1} data-chain-seq={chain.n + "-" + entry.seq}>
      {entry.kind === "reply" && !privateMode && <Face by={entry.by.kind} />}
      <div data-chat-bubble={incoming ? "agent" : undefined} className={cn("grid min-w-0 gap-1",
        incoming ? incomingMessage : privateMode ? "max-w-full" : "max-w-bubble",
        mine ? "justify-items-end" : "justify-items-start")}>
        <p className="sr-only">
          <span data-chain-who>
            {privateMode ? name : entryWho(entry)}
            {note !== null && <span data-chain-ask-note={note}> · {note}</span>}
          </span>
          {details?.requestLabel && " · " + details.requestLabel}
          {privateMode && entry.kind === "request" && entry.round !== null && " · Round " + entry.round}
          , {clock}
        </p>
        <div className={cn("flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-fg-muted", simple && "sr-only",
          privateMode && !mine && "w-full")}>
          {incoming && !details?.recovered && <ChatSender writer={entry.by.kind === "author"} provider={details?.session?.agent?.provider} />}
          <div aria-hidden data-chain-head className={cn("flex min-h-5 min-w-0 flex-wrap items-center gap-x-2", mine && "flex-row-reverse", incoming && "mr-auto")}>
            {details?.recovered && <History className="size-3.5" />}
            {(!incoming || entry.by.kind !== "author" || details?.recovered) && (
              <span className={privateMode && !details?.recovered && name !== "Clarification" ? "font-medium" : "font-semibold text-fg"}>{name}</span>
            )}
            {details?.requestLabel && !linkedWriter && <span className="font-medium text-fg tabular-nums">
              {inline && entry.kind === "request" ? "Entry " + entry.seq : details.requestLabel}
            </span>}
            {tag !== null && <Tag>{tag}</Tag>}
            {!privateMode && round !== null && <span>round {round}</span>}
            {!privateMode && <time dateTime={entry.at} className="tabular-nums">{clock}</time>}
            {note !== null && <span className={note === "not sent" ? "text-danger" : undefined}>{note}</span>}
          </div>
          {details?.session && <ReplySession session={details.session} />}
          {direct && <DirectQuestion chain={chain.n} question={direct} />}
          {chains && identity && chains.host.review.privateRuntime && entry.kind === "reply" && (
            <ReplyQuestion key={identity} identity={identity} api={chains.host.api} review={chains.host.review} chain={chain.n} entry={entry.seq} compact={!!inline && !linkedWriter && !!details?.requestLabel}
              label={name} requestLabel={details?.requestLabel} quote={details?.text ?? entry.text} refresh={chains.host.refresh} />
          )}
        </div>
        <div data-chat-bubble={privateMode && mine ? "user" : undefined}
          className={cn("grid max-w-full min-w-0 gap-2 text-base/relaxed", mine ? outgoingMessage : !privateMode && "rounded-xl rounded-tl-sm bg-muted px-3 py-2")}>
          {questions.map((question) => (
            <button key={question.seq} type="button" data-answer-to={question.seq}
              aria-label={inline && "chain" in question ? "Back to " + commentLabel(question) + " · " + question.text : undefined}
              className="flex min-w-0 items-center gap-1.5 rounded-sm text-left text-xs text-fg-muted hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              onClick={(e) => {
                const target = e.currentTarget.closest("[role=log]")?.querySelector<HTMLElement>(`[data-chain-seq="${chain.n}-${question.seq}"]`);
                target?.focus({ preventScroll: true });
                target?.scrollIntoView({ block: "center" });
              }}>
              <Reply aria-hidden className="size-3 shrink-0" />
              <span className="line-clamp-2 wrap-anywhere">
                {"chain" in question && (inline || questions.length > 1) && <span className="font-medium text-fg">
                  {inline ? "Entry " + question.seq : commentLabel(question)} · </span>}
                <Prose text={question.text} />
              </span>
            </button>
          ))}
          {answers !== null && !(entry.kind === "reply" && privateMode) && (
            <p className="flex min-w-0 items-center gap-1.5 text-xs text-fg-muted" data-chain-answers>
              <Reply aria-hidden className="size-3 shrink-0" />
              <Truncate>{`${answers.kind === "reply" ? entryName(answers) : "Your comment"}: ${quoteLine(answers.text)}`}</Truncate>
            </p>
          )}
          {quote}
          {entry.kind === "reply" ? (
            <div className="min-w-0" data-chain-text>
              <AnswerMarkdown source={details?.text ?? entry.text}
                read={entry.by.kind === "ask" ? chain.ask?.sources?.[entry.seq] : undefined} git={chains?.host.review.git} className="text-base/relaxed" />
            </div>
          ) : (
            <p className="whitespace-pre-line wrap-anywhere" data-chain-text>
              <Prose text={entry.text} />
            </p>
          )}
        </div>
        {chains && privateMode && entry.kind === "reply" && (
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-1">
            <ReplyEvidence review={chains.host.review} chain={chain} entry={entry} api={chains.host.api} refresh={chains.host.refresh} />
            {entry.by.kind === "author" && (inline || entry.seq !== chain.entries.at(-1)?.seq) &&
              chains.returned.get(chain.n)?.request.replySeq === entry.seq &&
              <FixDecision chains={chains} chain={chain} />}
          </div>
        )}
        {peer && mine && <FeedbackButton review={chains.host.review} about={chain.anchor} tip={chain.origin?.tip} text={entry.text} />}
      </div>
    </div>
  );
}

/** The note an Ask carries while the app sends it, or once T3 refused it. */
const noteOf = (chain: ChainView, entry: ChainEntry): string | null => (entry.kind === "ask" ? askNote(entry, chain.ask?.status ?? null) : null);

/** What a chain on a selection quotes, inside its first bubble: the place in the diff, and the words, under "The agent's question" for an answer from the box under a Needs you question. */
function ChainQuote({ anchor, excerpt }: { anchor: ChainAnchor; excerpt?: string | null }) {
  if (aboutWhole(anchor)) return null;
  return (
    <div className="grid min-w-0 gap-1">
      {anchor.kind === "diff" && <FromDiff spot={anchor.diff} />}
      {anchor.kind === "section" && anchor.section === "needs" && <p className="text-xs font-semibold text-fg-muted">The agent's question</p>}
      <blockquote className="min-w-0 whitespace-pre-wrap text-fg-muted wrap-anywhere" data-chain-quote>
        {anchor.kind === "diff" ? excerpt ?? anchor.quote : <Prose text={excerpt ?? anchor.quote} />}
      </blockquote>
    </div>
  );
}

/** Authored questions precede the exchange. Other selections are context on the first message. */
function ChainWords({ chain, question }: { chain?: ChainView; question?: string }) {
  return (
    <>
      <ol role="log" aria-label="The comment so far" className="grid min-w-0 gap-3" data-chain-log>
        {question && <li className={cn("grid min-w-0 gap-1", incomingMessage)} data-chat-bubble="agent" data-opening-question>
          <ChatSender writer />
          <p className="text-base/relaxed wrap-anywhere"><Prose text={question} /></p>
        </li>}
        {chain?.entries.map((entry, i) => (
          <li key={entry.seq} className="min-w-0">
            <Entry chain={chain} entry={entry} note={noteOf(chain, entry)} quote={!question && i === 0 ? <ChainQuote anchor={chain.anchor} excerpt={chain.origin?.excerpt} /> : null} />
          </li>
        ))}
      </ol>
      {chain && <AlsoChanged chain={chain} />}
    </>
  );
}

/** Long answers belong in a reading-width thread. Keep one reply field
 * mounted below the transcript, even as a question goes from pending to answered. */
function QuestionThread({ item, prompt, chain, close }: { item: ItemView; prompt: string; chain?: ChainView; close: () => void }) {
  const chains = useContext(ChainContext);
  const log = useRef<HTMLDivElement>(null);
  const bottom = useRef(true);
  const integration = useContext(LearnIntegration);
  const latest = chain?.entries.at(-1);
  const anchor = questionAnchor(item.id, prompt);
  const draft: DraftFor = chain ? { kind: "chain", n: chain.n } : anchor;
  const key = draftKey(draft);
  const draw = chains?.settled === false ? chains.draw : null;
  useEffect(() => draw?.(key), [draw, key]);
  useLayoutEffect(() => {
    const pane = log.current;
    if (!pane || !chain || !latest || !bottom.current) return;
    const entry = pane.querySelector<HTMLElement>(`[data-chain-seq="${chain.n}-${latest.seq}"]`);
    if (!entry) return;
    // Show the beginning of a long answer. Reading earlier messages wins
    // over automatically following a response that arrives in the background.
    const offset = entry.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;
    const end = pane.scrollHeight - pane.clientHeight;
    const previous = entry.closest("li")?.previousElementSibling;
    const previousTop = previous && previous.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;
    // Prefer the complete question above a slightly cropped bubble.
    const start = previousTop != null && previousTop < end && end - previousTop < 32 ? previousTop : offset;
    pane.scrollTop = Math.max(0, Math.min(start - 12, end));
  }, [latest?.seq, chain?.n]);
  if (!chains) return null;
  return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent data-question-thread={chain?.n ?? "new"} data-chain-card={chain?.n} data-no-dive
        initialFocus={() => log.current?.parentElement?.querySelector<HTMLElement>("[data-chain-words]") ?? log.current ?? true}>
        <DialogHeader heading={chain ? "Conversation" : "Comment on the question"} />
        <DialogDescription className="sr-only">Conversation about {item.content.title}</DialogDescription>
        <div className="grid shrink-0 gap-1 px-5 py-2">
          <Truncate className="text-sm font-medium">{item.content.title}</Truncate>
          {chain && <ChainHead chain={chain} heading={null} />}
        </div>
        <LearnIntegration.Provider value={{
          ...integration,
          onFile: integration.onFile && ((path, line, revision, from) => {
            integration.onFile?.(path, line, revision, from);
            close();
          }),
        }}>
          <div ref={log} tabIndex={0} data-question-log className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-card px-5 py-4"
            onScroll={e => {
              const pane = e.currentTarget;
              bottom.current = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 32;
            }}>
            <ChainWords chain={chain} question={prompt} />
            {chain && <RoundLine chain={chain} />}
            {chain && <AskLine chain={chain} />}
          </div>
        </LearnIntegration.Provider>
        {!chains.settled && <div className="max-h-1/2 shrink-0 overflow-y-auto p-3">
          <WordsBox draft={draft} label="Reply in this conversation"
            placeholder={chain ? "Ask a follow-up or request a change…" : "Reply or ask for help with this question…"}
            confirm={async (text, as) => {
              bottom.current = true;
              const refusal = await (chain ? chains.add(chain.n, text, as) : chains.start(anchor, text, as));
              if (refusal && !chains.drawn(key)) chains.showNotice(refusedNotice(refusal, text));
              return refusal;
            }} />
        </div>}
      </DialogContent>
    </Dialog>
  );
}

function PrivateStatus({ chain, compact }: { chain: ChainView; compact?: boolean }) {
  const status = outcome(chain);
  const number = !aboutWhole(chain.anchor) && chain.entries.some(e => e.kind === "request") ? "Comment " + chain.n : undefined;
  const summary = !number && !compact && status === "Answered privately";
  const label = <span className={compact ? "sr-only" : chain.ask?.clarification ? "font-semibold text-warning" : "font-medium text-fg"} data-message-outcome>{status}</span>;
  return (
    <div className={cn("flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-fg-muted", !chain.ask?.clarification && "mr-auto")}>
      {!summary && label}
      <OriginLabel origin={chain.origin} chain={chain} label={summary ? label : number} />
    </div>
  );
}

/** The other items the author's commits for a chain changed a file of, each of which opens its item. */
function AlsoChanged({ chain }: { chain: ChainView }) {
  const chains = useContext(ChainContext);
  if (chains === null || chain.alsoChanged.length === 0) return null;
  return (
    <div className="grid min-w-0 gap-1" data-chain-also>
      <p className="text-xs text-fg-muted">Also changed for this comment</p>
      <ul className="grid min-w-0 gap-0.5">
        {chain.alsoChanged.map((other) => (
          <li key={other.id} className="flex min-w-0 items-baseline gap-1.5">
            <GitCommitHorizontal aria-hidden className="size-3.5 shrink-0 self-center text-fg-muted" />
            <button type="button" onClick={() => chains.openItem(other.id)} className="min-w-0 rounded-sm text-left text-base font-medium wrap-anywhere outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" data-chain-also-item={other.id}>
              {plainProse(other.title)}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The box for the user's next words in a chain. A settled review has none. */
function NextWords({ chain, footer, chips, boxRef }: { chain: ChainView; footer?: boolean; chips?: boolean; boxRef?: Ref<HTMLTextAreaElement> }) {
  const chains = useContext(ChainContext);
  if (chains === null || chains.settled) return null;
  return <WordsBox draft={{ kind: "chain", n: chain.n }} confirm={(text, as) => chains.add(chain.n, text, as)} label={`Your next words on the ${chainName(chain)}`} placeholder={`Reply to Comment ${chain.n}…`} footer={footer} chips={chips} boxRef={boxRef} thread={chain.discuss.kind} grows reveal={chains.host.review.privateRuntime || chains.host.review.ownership === "peer"} />;
}

function CloseButton({ onClose }: { onClose: () => void }) {
  return (
    <Hint label="Close" shortcut="Esc" side="top" align="end">
      <Button variant="ghost" size="icon-xs" aria-label="Close" onClick={onClose} data-chain-close>
        <X aria-hidden />
      </Button>
    </Hint>
  );
}

/** What a card does as the focus comes and goes: the card that holds it paints the words its chain quotes. */
type Paints = { readonly onFocus: () => void; readonly onBlur: (e: FocusEvent<HTMLElement>) => void };

/**
 * A chain's card over the content, which its marker opens. It opens under the words it quotes, as the comment box does,
 * so they stay in sight, or under its marker when the page doesn't draw them. It is a dialog that is not modal. Esc and
 * a press outside close it, and its box's words wait. Opened from its marker it puts the caret in its box. Opened to be
 * read, from another page or a notice, or with no box, it takes the focus itself.
 */
function ChainCard({ chain, at, gone, caret, paints, onClose }: { chain: ChainView; at: Place; gone: boolean; caret: boolean; paints: Paints; onClose: () => void }) {
  const id = useId();
  const heading = `${id}-heading`;
  const review = useContext(ChainContext)?.host.review;
  const { ref: panel, left, maxWidth } = useLeft(at.x, 0);
  const placed = left !== null;
  const box = useRef<HTMLTextAreaElement>(null);
  useConversationSpace(panel, at.top, placed && !!(review?.privateRuntime || review?.ownership === "peer"));
  useCaret(box, placed && caret, "[data-chain-card]");
  useLayoutEffect(() => {
    const card = panel.current;
    if (!placed || card === null || (caret && box.current !== null)) return;
    if (focusClarification(card)) return;
    card.focus({ preventScroll: true });
    // The workspace puts a page it changes to at its top after this, so the card comes into view a frame later.
    requestAnimationFrame(() => card.scrollIntoView({ block: "nearest" }));
  }, [placed, panel, caret]);
  return (
    <OverlayPanel
      ref={panel}
      size="lg"
      role="dialog"
      aria-modal="false"
      aria-labelledby={heading}
      tabIndex={-1}
      style={{ maxWidth, top: at.top, left: left ?? 0, visibility: placed ? undefined : "hidden" }}
      onKeyDown={onEscape(onClose)}
      {...paints}
      data-no-dive
      data-chain-card={chain.n}
    >
      <ChainHead
        chain={chain}
        heading={
          <h2 id={heading} className={review?.privateRuntime || review?.ownership === "peer" ? "sr-only" : "min-w-0 flex-1 text-sm font-semibold"}>
            Comment
          </h2>
        }
      >
        <CloseButton onClose={onClose} />
      </ChainHead>
      <GoneLine gone={gone} />
      <RoundLine chain={chain} />
      <AskLine chain={chain} />
      <DiscussLine chain={chain} />
      <ChainWords chain={chain} />
      <NextWords chain={chain} footer boxRef={box} />
    </OverlayPanel>
  );
}

/** Where a chain sits: level with its quote, at the top of its section, or at the top of Comments when the page no longer draws its section. */
type Spot = { readonly top: number; readonly at: "quote" | "section" | "gone" };

/**
 * A chain's marker, which opens its card: on the content's edge, or in the margin for an approved chain. Its name says
 * the chain's state and the words it quotes. Only a marker on the edge opens a dialog.
 */
function ChainMarker({ chain, at, open, dialog, onToggle }: { chain: ChainView; at: Spot["at"] | undefined; open: boolean; dialog: boolean; onToggle: () => void }) {
  const look = CHAIN_LOOK[chain.state];
  const chains = useContext(ChainContext);
  const review = chains?.host.review;
  const privateMode = review?.privateRuntime || review?.ownership === "peer";
  const state = privateMode ? outcome(chain) : CHAIN_STATE_LABEL[chain.state];
  const name = `${state} ${chainName(chain)}`;
  const draft = chains?.drafts.get(draftKey({ kind: "chain", n: chain.n }));
  if (!dialog && privateMode && !aboutWhole(chain.anchor)) {
    const question = chain.entries.findLast(e => e.kind !== "reply");
    const count = chain.entries.filter(e => e.kind === "reply").length;
    const replies = count === 1 ? "1 reply" : count + " replies";
    const source = chain.anchor.kind === "diff" ? chain.anchor.diff.file : chain.anchor.quote;
    return <Button variant="ghost" size="choice" aria-expanded={false} onClick={onToggle}
      data-chain-marker={chain.n} data-chain-state={chain.state} data-marker-at={at}
      aria-label={`Comment ${chain.n} · ${name} · ${replies}${draft ? " · Draft" : ""} · ${question?.text ?? ""}`}>
      <ChevronRight aria-hidden className="text-fg-muted" />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-xs text-fg-muted">
          <span className={chain.ask?.clarification ? "font-semibold text-warning" : undefined}>{state}</span>
          {draft && <span className="font-medium text-accent">Draft</span>}
          <span className="ml-auto tabular-nums">{replies}</span>
        </span>
        <Truncate>{plainProse(question?.text ?? source)}</Truncate>
        <Truncate className="text-xs font-normal text-fg-muted">{`Comment ${chain.n} · ${source}`}</Truncate>
      </span>
    </Button>;
  }
  return (
    // No hint: the marker takes the focus once its chain starts, and a hint would cover the words it marks.
    <Button variant="outline" size="icon-xs" aria-label={draft && privateMode ? "Draft · " + name : name} aria-expanded={open} aria-haspopup={dialog ? "dialog" : undefined} onClick={onToggle} data-chain-marker={chain.n} data-chain-state={chain.state} data-marker-at={at}>
      {draft && privateMode ? <PenLine aria-hidden className="text-accent" /> : <look.icon aria-hidden className={TONE_TEXT[look.tone]} />}
    </Button>
  );
}

/**
 * A chain on a selection as its card in the margin. An approved chain's card, which its marker opened, closes with Esc
 * and its close button.
 */
function ChainItem({ chain, onClose, chips, gone = false, className, ...props }: { chain: ChainView; onClose?: () => void; chips?: boolean; gone?: boolean } & ComponentProps<"li">) {
  return (
    <li
      tabIndex={-1}
      className={cn("grid min-w-0 gap-3 rounded-md p-3 ring-1 ring-border outline-none focus-visible:ring-2 focus-visible:ring-ring", className)}
      onKeyDown={onClose === undefined ? undefined : onEscape(onClose)}
      data-chain-card={chain.n}
      {...props}
    >
      <ChainHead chain={chain} heading={<h3 className="sr-only">{chainName(chain)}</h3>}>
        {onClose !== undefined && (
          <div className="ml-auto">
            <CloseButton onClose={onClose} />
          </div>
        )}
      </ChainHead>
      <GoneLine gone={gone} />
      <RoundLine chain={chain} />
      <AskLine chain={chain} />
      <DiscussLine chain={chain} />
      <ChainWords chain={chain} />
      <NextWords chain={chain} chips={chips} />
    </li>
  );
}

// ---- the comments about a whole thing ----

/** What a Comments section is about, and its words: the box's name and placeholder, the log's name, and what it says with nothing said yet. */
const WHOLE = {
  item: { label: "A comment on the whole item", placeholder: "Ask or comment about the whole item", log: "Comments on this item", empty: "Words about the whole item. Select words above to comment on them." },
  review: {
    label: "A comment on the whole review",
    placeholder: "Ask or comment about the whole review",
    log: "Comments on this review",
    empty: "Words about the whole review: a question across chapters, or a change to how the review is split into chapters.",
  },
} as const;

/**
 * What a chain needs under its last entry in the conversation, on that entry's side: its state, Approve and Reply, the
 * line that its request waits in the open round, why its round ended, what its Asks and its thread in T3 are doing,
 * each with its Retry or Open in T3, and the other items its changes touched. An Ask being answered says so on the
 * left, where its answer lands. A settled review offers no Reply.
 */
function ChainFoot({ chain, mine, replying, onReply }: { chain: ChainView; mine: boolean; replying: boolean; onReply: (() => void) | null }) {
  const chains = useContext(ChainContext);
  const answering = chain.ask?.status.kind === "working";
  const privateMode = chains?.host.review.privateRuntime || chains?.host.review.ownership === "peer";
  const draft = privateMode && !replying && chains?.drafts.get(draftKey({ kind: "chain", n: chain.n }));
  const pending = clarificationPair(chain);
  return (
    <>
      <div className={cn("grid min-w-0 gap-1.5", mine ? "justify-items-end" : "justify-items-start", !mine && !privateMode && "pl-10")}>
        {!replying && pending?.reply && chain.entries.at(-1)?.seq !== pending.seq && (
          <blockquote className="line-clamp-3 text-sm wrap-anywhere"><span className="font-medium text-warning">Clarification · </span><Prose text={pending.reply.text} /></blockquote>
        )}
        <ChainHead chain={chain} heading={<h3 className="sr-only">{chainName(chain)}</h3>} onReply={onReply ?? undefined}>
          {onReply !== null && !chain.ask?.clarification && (
            <Button variant="ghost" size="xs" aria-label={`${draft ? "Resume draft reply" : "Reply"} to the ${chainName(chain)}`} onClick={onReply} data-chain-reply>
              <Reply aria-hidden />
              {draft ? "Resume draft" : "Reply"}
            </Button>
          )}
        </ChainHead>
        {inOpenRound(chain) && !privateMode && (
          <p className="text-xs text-fg-muted" data-chain-open-round>
            {IN_OPEN_ROUND}
          </p>
        )}
        <RoundLine chain={chain} />
        {!answering && <AskLine chain={chain} />}
        <DiscussLine chain={chain} />
        <AlsoChanged chain={chain} />
      </div>
      {answering && (
        <div className="flex min-w-0 items-start gap-3" data-chain-answering>
          <Face by="ask" flush />
          <div className="max-w-bubble min-w-0 rounded-xl rounded-tl-sm bg-muted px-3 py-2">
            <AskLine chain={chain} />
          </div>
        </div>
      )}
    </>
  );
}

/** Where the box at the foot of Comments points, and whether it takes the focus for it: with the box brought into view, or where the page is. */
// Before a writer question has a chain number, its exact text identifies the reply draft.
type Pointed = { readonly to: ChainN | string | null; readonly focus: "show" | "keep" | null };

/** The event `C` sends the box at the foot of Comments, which points it at a new comment and puts the caret in it. */
const COMMENT_ON_WHOLE = "comment-on-whole";

/** Points the box at the foot of the Comments in `root` at a new comment, and puts the caret in it. False when `root` has no such box. */
export function commentOnWhole(root: Element | null): boolean {
  const box = root?.querySelector("[data-comments-new]");
  if (box == null) return false;
  box.dispatchEvent(new Event(COMMENT_ON_WHOLE));
  return true;
}

/** A row of the conversation that is not an entry: a day's line, or what a chain needs under its last entry. It is no news, so the log does not announce it. */
const QUIET = { "aria-live": "off" } as const;

/**
 * Comments: the dives whose section is gone, then every entry of the chains about the whole item or the whole review as
 * one conversation, oldest first, with a line for each day and what each chain needs under its last entry. One box at
 * the foot starts a new chain, or, once Reply points it at a chain, adds to that chain. Esc and its close button point
 * it back, and each keeps its words. A settled review shows the conversation and no box or Reply. `shown` says whether
 * the section is drawn: on an item, `pageOf` says, since a chain whose section is gone sits at its top. The review's
 * Comments is drawn while it is open or has chains. An item draws it as a block of its page, and the overview as a
 * section of its own.
 */
function WholeComments({ about, chains: all, shown, goneDives = [], questions }: {
  about: Extract<ChainAnchor, { readonly kind: "item" | "review" }>;
  chains: readonly ChainView[];
  shown?: boolean;
  goneDives?: readonly SectionId[];
  questions?: { item: ItemView; list: React.RefObject<HTMLDivElement | null> };
}) {
  const chains = useContext(ChainContext);
  const chat = useContext(ItemChat);
  const [pointed, setPointed] = useState<Pointed>({ to: null, focus: null });
  const [expanded, expand] = useState<ReadonlySet<ChainN>>(new Set());
  const asked = chains?.host.asked;
  useLayoutEffect(() => {
    if (asked != null && all.some(chain => chain.n === asked && chain.state === "approved")) {
      expand(before => new Set(before).add(asked));
    }
  }, [asked]);
  // Keep an opened composer at its writing height. Otherwise a pointer down on
  // Reply blurs the field and moves that same button before the click lands.
  const [opened, setOpened] = useState(false);
  /** Where the box points now, for a send that lands after the user pointed it elsewhere. */
  const pointedNow = useRef(pointed);
  pointedNow.current = pointed;
  const box = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  /** The element in the conversation that holds the focus, and its chain, while it does. */
  const held = useRef<{ readonly el: Element; readonly chain: string } | null>(null);
  // The box is drawn anew for what it points at, so the focus it held goes on to the new one. Each press makes a new
  // object, so a press that points the box where it points already still moves the focus.
  useLayoutEffect(() => {
    if (pointed.focus === null) return;
    box.current?.focus({ preventScroll: true });
    if (pointed.focus === "show") box.current?.closest("[data-comments-new]")?.scrollIntoView({ block: "nearest" });
  }, [pointed]);
  // An entry that lands can move or redraw what sits under its chain's last entry, and the element there that held the
  // focus goes with it. The focus goes on to the chain's Reply, or to the chain on a settled review, which has none.
  useLayoutEffect(() => {
    const at = held.current;
    if (at === null || focused(log.current) === at.el || !adrift(log.current)) return;
    const card = log.current?.querySelector<HTMLElement>(`[data-chain-card="${at.chain}"]`);
    (card?.querySelector<HTMLElement>("[data-chain-reply], [data-resolved-thread]") ?? card)?.focus({ preventScroll: true });
  });
  const onC = useCallback((el: HTMLDivElement | null) => {
    if (el === null) return;
    const fresh = () => setPointed({ to: null, focus: "show" });
    el.addEventListener(COMMENT_ON_WHOLE, fresh);
    return () => el.removeEventListener(COMMENT_ON_WHOLE, fresh);
  }, []);
  if (chains === null) return null;
  const whole = all.filter((chain) => aboutWhole(chain.anchor));
  if (!(shown ?? (!chains.settled || whole.length > 0))) return null;
  const words = WHOLE[about.kind];
  const privateMode = chains.host.review.privateRuntime || chains.host.review.ownership === "peer";
  const said = conversationOf(whole);
  const byN = new Map(all.filter(chain => chains.inComments?.(chain) ?? aboutWhole(chain.anchor)).map(chain => [chain.n, chain]));
  const now = Date.now();
  const replying = typeof pointed.to === "number" ? byN.get(pointed.to) ?? null : null;
  const prompt = questions && typeof pointed.to === "string" && questions.item.content.open.includes(pointed.to)
    ? questionAnchor(questions.item.id, pointed.to) : null;
  const context = privateMode && replying ? replyContext(chains.host.review, replying) : undefined;
  const point = (to: Pointed["to"], focus: Pointed["focus"]) => setPointed({ to, focus });
  /**
   * Sends the box's words to what it points at, `to`. A refusal that lands once the box points elsewhere is said at once
   * in a notice, and shown when the box points back. Words a chain took while the box still points at it point the box
   * back at a new comment, with the caret if the box held it.
   */
  const sendTo =
    (to: Pointed["to"], anchor: ChainAnchor = about) =>
    async (text: string, as: Submission): Promise<Refusal | null> => {
      const refusal = typeof to === "number" ? await chains.add(to, text, as) : await chains.start(anchor, text, as);
      const still = pointedNow.current.to === to;
      if (refusal !== null && !still) chains.showNotice(refusedNotice(refusal, text));
      if (refusal === null && to !== null && still) point(null, box.current === focused(box.current) ? "show" : null);
      return refusal;
    };
  const rowsFor = (entries: typeof said, allowFold: boolean) => {
    const days = entries.map((one) => dayOf(one.entry.at, now));
    return entries.flatMap((one, i) => {
      const chain = byN.get(one.chain);
      if (chain === undefined) return [];
      // Collapse only settled exchanges. A specific return, draft or reply
      // always takes precedence. Keep interleaved entries in their original order.
      const resolved = privateMode && chain.state === "approved" && allowFold &&
        replying !== chain && !chains.drafts.has(draftKey({ kind: "chain", n: chain.n }));
      const folded = resolved && asked !== chain.n && !expanded.has(chain.n);
      const first = one.entry === chain.entries[0];
      if (folded && !first) return [];
      const day = days[i] ?? "";
      return [
        ...((privateMode && days[0] === days.at(-1)) || (i > 0 && days[i - 1] === day)
          ? []
          : [
              <li key={`day ${day}`} {...QUIET} className="flex min-w-0 items-center gap-3 text-xs text-fg-muted before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border" data-comments-day>
                {day}
              </li>,
            ]),
        ...(resolved && first ? [
          <li key={`resolved ${chain.n}`} className="min-w-0" data-chain-card={folded ? chain.n : undefined}>
            <Button size="choice" variant="ghost" aria-expanded={!folded} data-resolved-thread={chain.n}
              onClick={() => expand(before => {
                const next = new Set(before);
                if (folded) next.add(chain.n);
                else next.delete(chain.n);
                return next;
              })}>
              {folded ? <ChevronRight aria-hidden /> : <ChevronDown aria-hidden />}
              <span className="text-xs text-fg-muted" data-message-outcome={folded || undefined}>Resolved</span>
              <Truncate className="flex-1 font-normal">{plainProse(one.entry.text)}</Truncate>
              <span className="text-xs text-fg-muted tabular-nums">{chain.entries.length} {chain.entries.length === 1 ? "message" : "messages"}</span>
            </Button>
          </li>
        ] : []),
        ...(!folded ? [<li key={`${one.chain} ${one.entry.seq}`} className="min-w-0" data-entry-chain={chain.n}>
          <Entry chain={chain} entry={one.entry} note={noteOf(chain, one.entry)} answers={one.answers} round={one.round} />
        </li>] : []),
        ...(one.last && !folded
          ? [
              // Keyed by its chain, so an entry that lands at the end leaves it, and the focus in it, where they are.
              <li key={`foot ${chain.n}`} {...QUIET} tabIndex={-1} className={cn("grid min-w-0 gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring", privateMode ? "-mt-1" : "-mt-2")} data-chain-card={chain.n}>
                <ChainFoot chain={chain} mine={one.mine} replying={replying === chain} onReply={chains.settled ? null : () => point(chain.n, "show")} />
              </li>,
            ]
          : []),
      ];
    });
  };
  const rows = rowsFor(said, whole.length > 1);
  const prompts = questions?.item.content.open.map((text, i) => {
    const { item } = questions;
    const replies = chainsOnQuestion(item, text);
    const id = `${item.id}-question-${i}`;
    const draft = chains.drafts.get(draftKey(questionAnchor(item.id, text)))?.trim();
    return <li key={id} className="grid min-w-0 gap-2">
      <div className="grid min-w-0 justify-items-start gap-1 rounded-md" data-question={i}>
        <div className={cn("grid min-w-0 gap-1 outline-none focus-visible:ring-2 focus-visible:ring-ring", incomingMessage)}
          tabIndex={-1} data-opening-question data-chat-bubble="agent">
          <ChatSender writer />
          <p id={id} className="text-base/relaxed wrap-anywhere" data-chat-source=""><Prose text={text} /></p>
        </div>
        {!chains.settled && <div className="flex items-center gap-1">
          {(!replies.length || draft) && <Button variant="ghost" size="xs" aria-describedby={id}
            data-question-reply onClick={() => point(text, "show")}>
            <Reply aria-hidden />{draft && pointed.to !== text ? "Resume draft" : "Reply"}
          </Button>}
          {chat && <Hint label="Cite this question in private Chat" side="top">
            <Button variant="ghost" size="xs" aria-describedby={id} data-question-chat
              onClick={e => chat.current?.cite({ source: "review", quote: text, note: "" }, e.currentTarget)}>
              <Quote aria-hidden />Cite
            </Button>
          </Hint>}
        </div>}
      </div>
      {replies.length > 0 && <ol className="grid min-w-0 gap-3" aria-labelledby={id}>{rowsFor(commentEntries(replies), replies.length > 1)}</ol>}
    </li>;
  });
  const showPrompts = !!questions && (!!prompts?.length || questions.item.dives.some(d => d.section === "needs"));
  const empty = chains.settled ? (whole.length === 0 ? "A comment on a section the page no longer draws sits here." : null) : said.length === 0 ? words.empty : null;
  const body = (
    <>
      {privateMode && about.kind === "review" && (
        <div className="flex flex-wrap items-center gap-1">
          <LearnTools about={about} />
        </div>
      )}
      {goneDives.map((id) => (
        <div key={id} className="grid min-w-0 gap-2" data-gone-dives={id}>
          <p className="text-xs text-fg-muted">{GONE}</p>
          <SectionDives section={id} />
        </div>
      ))}
      {empty !== null && !privateMode && (
        <p className="text-base text-fg-muted" data-comments-empty-note>
          {empty}
        </p>
      )}
      {/* The log is in the page before its first entry, since a live region drawn with that entry may not announce it. */}
      <div
        ref={log}
        role="log"
        aria-label={words.log}
        className={cn("grid min-w-0 gap-3", !showPrompts && rows.length === 0 && "sr-only")}
        onFocus={(e) => {
          const chain = e.target.closest<HTMLElement>("[data-chain-card], [data-entry-chain]");
          held.current = chain === null ? null : { el: e.target, chain: chain.dataset.chainCard ?? chain.dataset.entryChain ?? "" };
        }}
        onBlur={(e) => {
          // Once the blur is over, a focused element still on the page was left by the user, not taken away by a change.
          const from = e.target;
          queueMicrotask(() => {
            if (from.isConnected && held.current?.el === from) held.current = null;
          });
        }}
        data-comments-list
      >
        {showPrompts && <div ref={questions.list} data-section="needs" className="grid min-w-0 gap-2">
          <ol className="grid min-w-0 gap-4">{prompts}</ol>
          <SectionDives section="needs" />
        </div>}
        {rows.length > 0 && <ol className={cn("grid min-w-0", privateMode ? "gap-3" : "gap-4")}>{rows}</ol>}
      </div>
      {!chains.settled && (
        <div
          ref={onC}
          className={composerSurface}
          onKeyDown={!replying && !prompt ? undefined : onEscape(() => point(null, "keep"))}
          data-comments-new
          data-writing={opened || undefined}
          onFocus={e => { if (e.target instanceof HTMLTextAreaElement) setOpened(true); }}
          data-comments-to={replying?.n}
        >
          {(replying || prompt) && (
            <div className="flex min-w-0 items-center gap-1.5 text-xs text-fg-muted" data-comments-replying={replying?.n ?? "writer"}>
              <Reply aria-hidden className="size-3 shrink-0" />
              <Truncate className="flex-1">{prompt ? "Replying to the review writer · " + quoteLine(prompt.quote) : context
                ? "Replying to " + context.label + " · " + quoteLine(plainProse(context.text))
                : `Replying to your comment: ${quoteLine(plainProse(replying?.entries[0]?.text ?? ""))}`}</Truncate>
              <Hint label="Stop replying" shortcut="Esc" side="top" align="end">
                <Button variant="ghost" size="icon-xs" aria-label="Stop replying" onClick={() => point(null, "keep")}>
                  <X aria-hidden />
                </Button>
              </Hint>
            </div>
          )}
          {prompt ? (
            <WordsBox key={draftKey(prompt)} draft={prompt} confirm={sendTo(pointed.to, prompt)} label="Reply to the review writer"
              placeholder="Write a reply…" boxRef={box} conversation />
          ) : replying === null ? (
            <WordsBox key={draftKey(about)} draft={about} confirm={sendTo(null)} label={words.label} placeholder={words.placeholder} boxRef={box} conversation />
          ) : (
            <WordsBox
              key={draftKey({ kind: "chain", n: replying.n })}
              draft={{ kind: "chain", n: replying.n }}
              confirm={sendTo(replying.n)}
              label={`Your next words on the ${chainName(replying)}`}
              placeholder="Write a reply…"
              boxRef={box}
              thread={replying.discuss.kind}
              conversation
            />
          )}
        </div>
      )}
    </>
  );
  return about.kind === "item" ? (
    <PageSection heading="Comments" data-comments={about.kind} data-no-dive>
      {body}
    </PageSection>
  ) : (
    <Section heading="Comments" data-comments={about.kind} data-no-dive>
      {body}
    </Section>
  );
}

/**
 * The item's Comments, after Also on file and before Threads: the dives whose section is gone, the conversation about the
 * whole item, and its box. `shown` is `pageOf`'s word on whether it is drawn, and `goneDives` the sections of the dives
 * the page no longer draws.
 */
export function CommentsFoot({ item, shown, goneDives, questionList }: { item: ItemView; shown: boolean; goneDives: readonly SectionId[]; questionList?: React.RefObject<HTMLDivElement | null> }) {
  return <WholeComments about={{ kind: "item", item: item.id }} chains={item.chains} shown={shown} goneDives={goneDives}
    questions={questionList && { item, list: questionList }} />;
}

/**
 * Says each reply that lands on one of `chains`, and raises a notice of those out of sight, whose Show calls `onShow`.
 * `shown` says whether a chain is in sight now. Nothing opens until the user asks.
 */
function useReplyNews(chains: readonly ChainView[], shown: (chain: ChainView) => boolean, layout: () => ChainLayout, say: (text: string) => void, showNotice: (notice: Notice) => void, onShow: (n: ChainN) => void): void {
  const read = useRef(chains);
  useEffect(() => {
    const before = read.current;
    read.current = chains;
    const news = replyNews(before, chains, layout(), new Set(chains.filter(shown).map((chain) => chain.n)));
    if (news === null) return;
    const pending = chains.find(chain => chain.ask?.clarification &&
      before.find(old => old.n === chain.n)?.ask?.clarification?.reply !== chain.ask.clarification.reply);
    if (pending) {
      const title = "A clarification needs your reply";
      say(title + ".");
      if (!shown(pending)) showNotice({ title, detail: quoteLine(clarificationPair(pending)?.reply?.text ?? ""), tone: "warning", ms: NEWS_MS,
        action: { label: "Reply", run: () => onShow(pending.n) } });
      return;
    }
    say(news.line);
    const { notice } = news;
    if (notice !== null) showNotice({ title: notice.title, detail: notice.detail, tone: "info", ms: NEWS_MS, action: { label: "Show", run: () => onShow(notice.chain) } });
  }, [chains]);
}

/**
 * The overview's Comments: the chains about the whole review, drawn as an item draws its chains about the whole item,
 * and a box for a new one with the same three buttons. A request made here joins the open round. A chain asked for, by
 * the header's dropdown, an item's "Changed for" line or a notice's Show, takes the focus and comes into view once it is
 * drawn. A reply that lands is said, and a notice says so of one out of sight.
 */
export function ReviewComments({
  api,
  review,
  act,
  tell,
  refresh,
  showNotice,
  onItem,
  asked,
  onAsked,
  onShow,
}: {
  api: Api;
  review: ReviewView;
  act: Act;
  tell: (action: UserAction) => Promise<string | null>;
  refresh: () => void;
  showNotice: (notice: Notice) => void;
  onItem: (item: ItemId) => void;
  /** A chain about the whole review asked to open. `onAsked` takes the ask back once it is met or can't be. */
  asked: ChainN | null;
  onAsked: () => void;
  /** Asks for a chain about the whole review to open. */
  onShow: (n: ChainN) => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [say, live] = useSay("data-chain-live");
  const sends = useSends(review.review.id);
  const chains = chainActions({ api, review, asked, act, tell, refresh, say, layout: () => "markers", openItem: onItem, sections: null, sends, showNotice });
  useReplyNews(review.chains, (chain) => inView(frame.current?.querySelector(commentsCardOf(chain.n))), () => "markers", say, showNotice, onShow);
  useLayoutEffect(() => {
    if (asked === null) return;
    onAsked();
    const card = frame.current?.querySelector<HTMLElement>(commentsCardOf(asked));
    if (card == null) return;
    if (focusClarification(card)) return;
    card.focus({ preventScroll: true });
    // The workspace puts a page it changes to at its top after this, so the card comes into view a frame later.
    requestAnimationFrame(() => { if (focused(card) === card) revealConversation(card); });
  }, [asked]);
  return (
    <div ref={frame} className="grid min-w-0">
      <ChainContext.Provider value={chains}>
        <Learning api={api} review={review} refresh={refresh} onItem={onItem}>
          <WholeComments about={{ kind: "review" }} chains={review.chains} />
        </Learning>
      </ChainContext.Provider>
      {live}
    </div>
  );
}

/** What the box under a question says of its two confirms, and that the user's approval of the item stays as it is. */
export const QUESTION_HINT = "Ask (Alt+Enter) is answered here. Request change (Ctrl+Enter) joins the open round. Your approval stays.";

/**
 * The box under a question of Needs you, in the question's own card. Its words start a chain that quotes the question
 * whole, as a comment box on its words would, with Discuss in T3, Ask and Request change. It starts one line tall and
 * shows its buttons once it has the focus or holds words. Its words are kept for the review under the question, so they
 * wait through a move to another item, the panel opening or closing, and a refusal, and words on their way take no
 * second send. A refusal that lands once no box shows them, since the card was dismissed, the user went to another item
 * or the author rewrote the question, is said at once in a notice, and the box shows it again with the words on return.
 * Esc leaves the box and keeps its words. A settled review has none.
 */
export function QuestionBox({ item, question, describedBy, onLeave }: { item: ItemId; question: string; describedBy: string; onLeave: () => void }) {
  const chains = useContext(ChainContext);
  const about = questionAnchor(item, question);
  const key = draftKey(about);
  const draw = chains?.settled === false ? chains.draw : null;
  useEffect(() => draw?.(key), [draw, key]);
  if (chains === null || chains.settled) return null;
  return (
    <WordsBox
      draft={about}
      confirm={async (text, as) => {
        const refusal = await chains.start(about, text, as);
        if (refusal !== null && !chains.drawn(key)) chains.showNotice(refusedNotice(refusal, text));
        return refusal;
      }}
      label="Your answer"
      placeholder="Answer, or ask about it"
      chips={false}
      grows
      reveal
      hint={QUESTION_HINT}
      describedBy={describedBy}
      onEscape={onLeave}
    />
  );
}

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
const commentsCardOf = (n: ChainN) => `[data-comments-list] [data-chain-card="${n}"]`;
/** A chain as one layout draws it. The old layout is still drawn as the switch is seen, so each looks only in its own place. */
const drawnIn = (layout: ChainLayout, n: ChainN) => (layout === "margin" ? `[data-chain-margin] ${markerOf(n)}, ${marginCardOf(n)}` : `[data-chain-strip] ${markerOf(n)}`);

/** What the item page asks of the chain layer from outside it: a selection the dive layer read, for a comment's box. */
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
  const privateRail = !!review.privateRuntime || review.ownership === "peer";
  // A writer prompt has no chain number until the first message is accepted.
  // Opening or closing an untouched prompt never creates a pending request.
  const [questionId, openQuestion] = useState<string | ChainN | null>(null);
  const question = typeof questionId === "string" ? chainsOnQuestion(item, questionId).at(-1)
    : item.chains.find(chain => chain.n === questionId);
  const origin = question?.anchor;
  const prompt = item.content.open.find(text => typeof questionId === "string" ? text === questionId
    : origin?.kind === "section" && questionAnchor(item.id, text).quote === origin.quote);
  const inQuestions = (chain: ChainView) => privateRail && opensQuestion(chain.anchor, item);
  const inComments = (chain: ChainView) => aboutWhole(chain.anchor) || (!!review.privateRuntime && inQuestions(chain));
  const marked = item.chains.flatMap((chain) => (aboutWhole(chain.anchor) || inQuestions(chain) ? [] : [{ chain, about: chain.anchor }]));
  const [box, setBox] = useState<Box | null>(null);
  const [card, setCard] = useState<ChainN | null>(null);
  const [selected, selectDiscussion] = useState<ChainN | null>(null);
  const lead = privateRail ? leadDiscussion(marked.map(({ chain }) => chain), selected) : undefined;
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
      if (privateRail) selectDiscussion(done.chain);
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
      if (privateRail) setShowing(n);
      else focusNext.current = marginCardOf(n);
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
      if (privateRail && card === null) selectDiscussion(n);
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
    openPrompt: privateRail && !review.privateRuntime ? openQuestion : undefined,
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
    if (layout === "margin" && marked.some(({ chain }) => chain.n === card && (privateRail ? chain.n === lead : !foldsInMargin(chain)))) setCard(null);
  }, [layout, card, item.chains, privateRail, lead]);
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
    if (privateRail && !review.privateRuntime && item.chains.some(chain => chain.n === n && inQuestions(chain))) {
      openQuestion(n);
      return;
    }
    if (privateRail && onSelection) {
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
    const { layout, shift } = layoutOf(root, pane, cardWidth, chains, !!review.privateRuntime);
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
    if (privateRail && !inComments(chain) && measured.current && !samePlaced(placed, measured.current)) return;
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
  const folded = (chain: ChainView) => privateRail ? chain.n !== (card ?? lead) : foldsInMargin(chain) && card !== chain.n;
  const top = (n: ChainN) => spots.get(n)?.top ?? 0;
  const opened = placed.opened !== null && placed.opened.n === card ? marked.find(({ chain }) => chain.n === card)?.chain : undefined;
  return (
    <div ref={frame} className={cn("relative grid min-w-0 gap-4", review.privateRuntime ? "px-4" : "pr-8")} data-chain-layer={layout}>
      <ChainContext.Provider value={chains}>
        {children}
        {layout === "markers" &&
          marked.map(({ chain }) => {
            const spot = spots.get(chain.n);
            return spot === undefined ? null : (
              <div key={chain.n} className={cn("absolute", review.privateRuntime ? "-right-3" : "right-0")} style={{ top: spot.top }} data-no-dive data-chain-strip>
                <ChainMarker chain={chain} at={spot.at} open={card === chain.n} dialog onToggle={() => toggle(chain.n)} />
              </div>
            );
          })}
        {prompt && <QuestionThread item={item} prompt={prompt} chain={question} close={() => openQuestion(null)} />}
        <MarginDialogs>
          {layout === "margin" && marked.length > 0 && (
            <ul aria-label="Comments beside the item" className="absolute inset-y-0 w-margin" style={{ left: review.privateRuntime ? "100%" : `calc(100% + ${MARGIN_INSET}px)` }} data-no-dive data-chain-margin>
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
                      onClose={card === chain.n && (privateRail || foldsInMargin(chain)) ? closeCard : undefined}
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
