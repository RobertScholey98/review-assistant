import { ChevronDown, ChevronRight, Quote, Reply, X } from "lucide-react";
import { ItemChat } from "../chat/context";
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader } from "@/components/ui/dialog";
import { Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import { cn } from "cn";
import { type ChainAnchor, type ChainN, type ChainView, type ItemId, type ItemView, type ReviewView, type UserAction } from "../../core/types";
import { plainProse } from "../../core/voice";
import { composerSurface } from "./Composer";
import { adrift, focused } from "../panes/windows";
import { revealConversation } from "./position";
import { replyContext } from "./evidence";
import { clarificationPair } from "./conversation";
import { Learning, LearnTools } from "../learning/Learning";
import type { Api } from "../api";
import { aboutWhole, chainName, commentEntries, conversationOf, dayOf, draftKey, replyNews, type ChainLayout, type DraftFor } from "../chainPage";
import { inView } from "../Selection";
import { quoteLine } from "../divePage";
import { chainsOnQuestion, questionAnchor } from "../needsPage";
import { useSay } from "../hooks";
import { LearnIntegration } from "../learning/integration";
import { ChatSender, incomingMessage } from "./ChatSender";
import { NEWS_MS, type Notice } from "../notice";
import { PageSection, Prose, Section } from "../page";
import type { Act } from "../api";
import { type Refusal, refusedNotice, type Submission, ChainContext, chainActions, useSends } from "./chainActions";
import { WordsBox } from "./WordsBox";
import { focusClarification, ChainHead, RoundLine, AskLine, Face, Entry, noteOf, ChainWords, AlsoChanged } from "./ChainEntries";
import { onEscape } from "./ChainCards";

export const commentsCardOf = (n: ChainN) => `[data-comments-list] [data-chain-card="${n}"]`;

export function QuestionThread({ item, prompt, chain, close }: { item: ItemView; prompt: string; chain?: ChainView; close: () => void }) {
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
 * line that its request waits in the open round, why its round ended, the status of its questions,
 * each with its Retry or Open in T3, and the other items its changes touched. An Ask being answered says so on the
 * left, where its answer lands. A settled review offers no Reply.
 */
function ChainFoot({ chain, mine, replying, onReply }: { chain: ChainView; mine: boolean; replying: boolean; onReply: (() => void) | null }) {
  const chains = useContext(ChainContext);
  const answering = chain.ask?.status.kind === "working";

  const draft = !replying && chains?.drafts.get(draftKey({ kind: "chain", n: chain.n }));
  const pending = clarificationPair(chain);
  return (
    <>
      <div className={cn("grid min-w-0 gap-1.5", mine ? "justify-items-end" : "justify-items-start", false)}>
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

        <RoundLine chain={chain} />
        {!answering && <AskLine chain={chain} />}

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
 * Show the comments on the whole item or the whole review as
 * one conversation, oldest first, with a line for each day and what each chain needs under its last entry. One box at
 * the foot starts a new chain, or, once Reply points it at a chain, adds to that chain. Esc and its close button point
 * it back, and each keeps its words. A settled review shows the conversation and no box or Reply. `shown` says whether
 * the section is drawn: on an item, `pageOf` says, since a chain whose section is gone sits at its top. The review's
 * Comments is drawn while it is open or has chains. An item draws it as a block of its page, and the overview as a
 * section of its own.
 */
function WholeComments({ about, chains: all, shown, questions }: {
  about: Extract<ChainAnchor, { readonly kind: "item" | "review" }>;
  chains: readonly ChainView[];
  shown?: boolean;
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

  const said = conversationOf(whole);
  const byN = new Map(all.filter(chain => chains.inComments?.(chain) ?? aboutWhole(chain.anchor)).map(chain => [chain.n, chain]));
  const now = Date.now();
  const replying = typeof pointed.to === "number" ? byN.get(pointed.to) ?? null : null;
  const prompt = questions && typeof pointed.to === "string" && questions.item.content.open.includes(pointed.to)
    ? questionAnchor(questions.item.id, pointed.to) : null;
  const context = replying ? replyContext(chains.host.review, replying) : undefined;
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
      const resolved = (chain.state === "approved") && allowFold &&
        replying !== chain && !chains.drafts.has(draftKey({ kind: "chain", n: chain.n }));
      const folded = resolved && asked !== chain.n && !expanded.has(chain.n);
      const first = one.entry === chain.entries[0];
      if (folded && !first) return [];
      const day = days[i] ?? "";
      return [
        ...(((days[0] === days.at(-1))) || (i > 0 && days[i - 1] === day)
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
              <li key={`foot ${chain.n}`} {...QUIET} tabIndex={-1} className={cn("grid min-w-0 gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring", "-mt-1")} data-chain-card={chain.n}>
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
  const body = (
    <>
      {(about.kind === "review") && (
        <div className="flex flex-wrap items-center gap-1">
          <LearnTools />
        </div>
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

        </div>}
        {rows.length > 0 && <ol className={cn("grid min-w-0", "gap-3")}>{rows}</ol>}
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

export function CommentsFoot({ item, shown, questionList }: { item: ItemView; shown: boolean; questionList?: React.RefObject<HTMLDivElement | null> }) {
  return <WholeComments about={{ kind: "item", item: item.id }} chains={item.chains} shown={shown}
    questions={questionList && { item, list: questionList }} />;
}

/**
 * Says each reply that lands on one of `chains`, and raises a notice of those out of sight, whose Show calls `onShow`.
 * `shown` says whether a chain is in sight now. Nothing opens until the user asks.
 */
export function useReplyNews(chains: readonly ChainView[], shown: (chain: ChainView) => boolean, layout: () => ChainLayout, say: (text: string) => void, showNotice: (notice: Notice) => void, onShow: (n: ChainN) => void): void {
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
 * whole, as a comment box on its words would, with Ask and Request change. It starts one line tall and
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
