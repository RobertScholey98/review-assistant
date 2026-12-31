import { Check, CircleHelp, GitCommitHorizontal, History, PenLine, Reply, Sparkles } from "lucide-react";
import { useContext, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import { cn } from "cn";
import { type ChainAnchor, type ChainEntry, type ChainView, type RoundN } from "../../core/types";
import { plainProse } from "../../core/voice";
import { focused } from "../panes/windows";
import { DismissClarification } from "./Clarification";
import { commentLabel } from "../progress/work";
import { entryDetails } from "./evidence";
import { fixForReply } from "../navigation/handback";
import { LearnIntegration } from "../learning/integration";
import { decisionSeq, FixDecision } from "./FixDecision";
import { standing, type Standing } from "./standing";
import { ChooseRequest, OpenTopic } from "./TopicLink";
import { opinionKey } from "./opinion";
import { ReplyQuestion } from "../document/ReplyQuestion";
import { clarificationPair, outcome, privateProblem } from "./conversation";
import { FeedbackButton } from "./Promotion";
import { DirectQuestion, OriginLabel, ReplyEvidence, ReplySession } from "./EvidenceLabel";
import { aboutWhole, askLine, askNote, chainName, chainRoundLine, clockOf, entryName, inOpenRound } from "../chainPage";
import { FromDiff, LineIcon, TONE, useSeconds } from "../Selection";
import { quoteLine, type PhaseLine } from "../divePage";
import { ChatSender, incomingMessage, outgoingMessage } from "./ChatSender";
import { AnswerMarkdown } from "./AnswerReferences";
import { Prose } from "../page";
import type { RetryTarget } from "./commentDelivery";
import { RetryButton } from "../Rounds";
import { Tag } from "../status";
import { type Chains, ChainContext } from "./chainActions";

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
export function focusClarification(card: HTMLElement) {
  const reply = card.querySelector<HTMLButtonElement>("[data-clarification-reply]");
  if (!reply) return false;
  requestAnimationFrame(() => { if (reply.isConnected) reply.click(); });
  return true;
}

/** A chain's state, its heading and Approve, which resolves it. A settled review offers no Approve. */
export function ChainHead({ chain, heading, children, onReply }: { chain: ChainView; heading: ReactNode; children?: ReactNode; onReply?: () => void }) {
  const chains = useContext(ChainContext);
  const [approving, setApproving] = useState(false);
  const [refusal, setRefusal] = useState("");
  if (chains === null) return null;

  const pending = clarificationPair(chain);
  const work = chains.returned.get(chain.n);
  const canAccept = fixForReply(chains.host.review, chain, work);
  // Group the decision with Reply when the footer belongs to this exact fix.
  // A later side question must leave the decision with the writer's original entry.
  const inComments = chains.inComments?.(chain) ?? aboutWhole(chain.anchor);
  const fixHere = inComments && chain.entries.length > 0 && decisionSeq(chains, chain) === chain.entries.at(-1)?.seq;
  const replyFirst = inComments;
  // Directly under the question, its own heading already says so.
  const asked = inComments && work?.kind === "question" && work.request.replySeq === chain.entries.at(-1)?.seq;
  const several = (chain.parts?.filter(part => part.state === "open").length ?? 0) > 1;
  const resolve = !chains.settled && !pending && chain.state !== "approved" && (several ? <ChooseRequest chain={chain} /> :
    <Button
      size="xs"
      variant="ghost"
      disabled={approving || inOpenRound(chain)}
      aria-label={canAccept ? "Resolve only this conversation without approving the change" : `Resolve ${chainName(chain)}`}
      onClick={(e) => {
        focusChainBox(e.currentTarget);
        setRefusal("");
        setApproving(true);
        void chains.approve(chain, setRefusal).then(() => setApproving(false));
      }}
      data-chain-approve
    >
      <Check aria-hidden />
      {canAccept ? "Resolve only" : "Resolve"}
    </Button>
  );
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-1.5", (pending || fixHere) && "w-full")}>
      {fixHere ? <FixDecision chains={chains} chain={chain} inline={false} /> : <PrivateStatus chain={chain} compact={asked || inOpenRound(chain)} />}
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
        <DismissClarification key={pending.seq} chain={chain} resolve={() => chains.approve(chain, setRefusal)} />
      </>}
      {replyFirst && children}
      {resolve && canAccept ? <Hint label="Close this conversation without approving the change" side="top">{resolve}</Hint> : resolve}
      {refusal && chain.state !== "approved" && <p role="alert" className="text-danger">{privateProblem(refusal)}</p>}
      {fixHere ? <PrivateStatus chain={chain} compact /> : !replyFirst && children}
    </div>
  );
}

/** Explain why a comment moved out of its original section. */
const GONE = "The section this was about is no longer on the page.";

/** Says a chain's section is no longer on the page, so the chain sits at the top of Comments. */
export function GoneLine({ gone }: { gone: boolean }) {
  return gone ? (
    <p className="text-xs text-fg-muted" data-chain-gone>
      {GONE}
    </p>
  ) : null;
}

/** Why an open chain's round ended, with Retry, which a settled review leaves out. Nothing while its round runs. */
export function RoundLine({ chain }: { chain: ChainView }) {
  const chains = useContext(ChainContext);
  const row = useRef<HTMLDivElement>(null);
  const line = chainRoundLine(chain);
  const round = chain.round;
  if (chains === null || line === null || round === null) return null;
  return (
    <div ref={row} className="flex min-w-0 items-start gap-2" data-chain-round={round.status.kind}>
      <p className="min-w-0 flex-1 text-xs text-fg-muted wrap-anywhere" data-chain-round-line>
        {(round.status.kind === "unsent" ? "Change request wasn’t sent. " + privateProblem(round.status.error) : "The writer’s run ended before a reply arrived.")}
      </p>
      {!chains.settled && chains.host.review.ownership !== "peer" && (
        <RetryButton
          target={{ review: chains.host.review.review.id, kind: "retry_round", round: round.n }}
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

/** Show the status of unanswered questions and any available recovery action. */
export function AskLine({ chain }: { chain: ChainView }) {
  const chains = useContext(ChainContext);
  const now = useSeconds(chain.ask?.status.kind === "working");
  const line = chains === null ? null : askLine(chain, now, chains.settled);
  if (chains === null || chain.ask === null || line === null) return null;
  const privateText: Partial<Record<typeof chain.ask.status.kind, string>> = {
    sending: "Sending your private question…",
    blocked: "The assistant needs your response to continue.",
    lost: "The answer is unavailable. Retry to ask again.",
    failed: "The assistant couldn’t answer. Try again.",
    stopped: "The assistant stopped before answering.",
    unsent: chain.ask.status.kind === "unsent" ? chain.ask.status.error : "",
  };

  const message = privateProblem(privateText[chain.ask.status.kind] ?? line.text);
  const waiting = chain.ask.status.kind === "blocked" && !chains.settled
    ? chains.host.review.sessions?.find(s => s.role === "question" && s.chain === chain.n && s.pending > 0) : undefined;
  return (
    <StatusLine
      of="ask"
      target={{ review: chains.host.review.review.id, kind: "retry_ask", chain: chain.n }}
      status={chain.ask.status.kind}
      line={chain.ask.problem ? { ...line, text: privateProblem(chain.ask.problem), tone: "danger" } : { ...line, text: message }}
      name={`question in the ${chainName(chain)}`}
      retry={line.retry ? () => chains.retryAsk(chain.n) : null}
      action={waiting && <OpenStanding open={{ kind: "session", key: waiting.key }} />}
    />
  );
}

function StatusLine({ of, status, line, name, target, retry, action }: { target: RetryTarget; of: "ask"; status: string; line: PhaseLine; name: string; retry: (() => Promise<boolean>) | null; action?: ReactNode }) {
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
      {action}
      {retry !== null && (
        <RetryButton
          target={target}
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

export function Face({ by, flush = false }: { by: "author" | "ask"; flush?: boolean }) {
  const Icon = by === "author" ? PenLine : Sparkles;
  return (
    <span aria-hidden className={cn("grid size-7 shrink-0 place-items-center rounded-full bg-muted text-fg-muted", !flush && "mt-6")}>
      <Icon className="size-3.5" />
    </span>
  );
}

/**
 * One entry of a chain, as the conversation under Comments and a chain's card both draw it. The user's words sit on the
 * right in a bubble washed with the accent, and an agent's reply on the left beside its face. A head over the bubble
 * names who, the kind of words the user wrote, an author's round, and the time. A screen reader hears who wrote it and
 * when, not which side it sits on. `answers` is the entry of its chain it follows, named in one line at the bubble's top,
 * and `quote` what the chain quotes, inside its first bubble. An agent's reply is drawn from the Markdown subset, and the
 * user's words support inline code.
 */
export function Entry({ chain, entry, note = null, answers = null, quote = null, round = null }: { chain: ChainView; entry: ChainEntry; note?: string | null; answers?: ChainEntry | null; quote?: ReactNode; round?: RoundN | null }) {
  const chains = useContext(ChainContext);
  const peer = chains?.host.review.ownership === "peer";

  const mine = entry.kind !== "reply";
  const incoming = !mine;
  const details = chains ? entryDetails(chains.host.review, chain, entry) : undefined;
  const inline = !(chains?.inComments?.(chain) ?? aboutWhole(chain.anchor));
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
  const tag = null;
  const simple = mine && entry.kind !== "request" && !note;
  const clock = clockOf(entry.at);
  const returned = chains?.returned.get(chain.n);
  const asks = !mine && !chains?.settled && returned?.kind === "question" && returned.request.replySeq === entry.seq;
  const decided = !!chains && !mine && decisionSeq(chains, chain) === entry.seq;
  return (
    <div className={cn("flex min-w-0 items-start gap-3 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring", mine && ["ml-auto w-fit", inline ? "max-w-full" : "max-w-bubble"], mine && "flex-row-reverse")} data-chain-entry={entry.kind} tabIndex={-1} data-chain-seq={chain.n + "-" + entry.seq}>

      <div data-chat-bubble={incoming ? "agent" : undefined} className={cn("grid min-w-0 gap-1",
        incoming ? incomingMessage : "max-w-full", asks && "border-l-2 border-warning",
        mine ? "justify-items-end" : "justify-items-start")}>
        <p className="sr-only">
          <span data-chain-who>
            {name}
            {note !== null && <span data-chain-ask-note={note}> · {note}</span>}
          </span>
          {details?.requestLabel && " · " + details.requestLabel}
          {(entry.kind === "request") && entry.round !== null && " · Round " + entry.round}
          , {clock}
        </p>
        <div className={cn("flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-fg-muted", simple && "sr-only",
          !mine && "w-full")}>
          {incoming && !details?.recovered && <ChatSender writer={entry.by.kind === "author"} provider={details?.session?.agent?.provider} />}
          <div aria-hidden data-chain-head className={cn("flex min-h-5 min-w-0 flex-wrap items-center gap-x-2", mine && "flex-row-reverse", incoming && "mr-auto")}>
            {details?.recovered && <History className="size-3.5" />}
            {(!incoming || entry.by.kind !== "author" || details?.recovered) && (
              <span className={!details?.recovered && name !== "Clarification" ? "font-medium" : "font-semibold text-fg"}>{name}</span>
            )}
            {details?.requestLabel && !linkedWriter && <span className="font-medium text-fg tabular-nums">
              {inline && entry.kind === "request" ? "Entry " + entry.seq : details.requestLabel}
            </span>}
            {tag !== null && <Tag>{tag}</Tag>}


            {note !== null && <span className={note === "not sent" ? "text-danger" : undefined}>{note}</span>}
          </div>
          {asks && <span className="inline-flex items-center gap-1 font-semibold text-warning" data-writer-question={entry.seq}>
            <CircleHelp aria-hidden className="size-3.5" />Needs your answer</span>}
          {details?.session && <ReplySession session={details.session} />}
          {direct && <DirectQuestion chain={chain.n} question={direct} />}
          {chains && identity && entry.kind === "reply" && (
            <ReplyQuestion key={identity} identity={identity} api={chains.host.api} review={chains.host.review} chain={chain.n} entry={entry.seq} compact={!!inline && !linkedWriter && !!details?.requestLabel}
              label={name} requestLabel={details?.requestLabel} quote={details?.text ?? entry.text} refresh={chains.host.refresh} showNotice={chains.host.showNotice} />
          )}
        </div>
        <div data-chat-bubble={mine ? "user" : undefined}
          className={cn("grid max-w-full min-w-0 gap-2 text-base/relaxed", mine ? outgoingMessage : false)}>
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
          {answers !== null && !((entry.kind === "reply")) && (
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
        {chains && entry.kind === "reply" && (
          <div className="grid w-full min-w-0 gap-1.5">
            <ReplyEvidence review={chains.host.review} chain={chain} entry={entry} api={chains.host.api} refresh={chains.host.refresh} decided={decided} asking={asks} />
            {decided && (inline || entry.seq !== chain.entries.at(-1)?.seq) && <FixDecision chains={chains} chain={chain} inline={inline} />}
          </div>
        )}
        {peer && mine && <FeedbackButton review={chains.host.review} about={chain.anchor} tip={chain.origin?.tip} text={entry.text} />}
      </div>
    </div>
  );
}

/** The note an Ask carries while the app sends it, or once T3 refused it. */
export const noteOf = (chain: ChainView, entry: ChainEntry): string | null => (entry.kind === "ask" ? askNote(entry, chain.ask?.status ?? null) : null);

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
export function ChainWords({ chain, question }: { chain?: ChainView; question?: string }) {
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

/** Go straight to the response or diagnosis that the conversation can't offer itself. */
function OpenStanding({ open }: { open: NonNullable<Standing["open"]> }) {
  const links = useContext(OpenTopic);
  const { onSession } = useContext(LearnIntegration);
  const session = open.kind === "session" ? open.key : undefined;
  const go = session !== undefined && onSession ? () => onSession(session) : links ? () => links.activity(open) : undefined;
  return go ? <Button type="button" size="xs" variant={session === undefined ? "ghost" : "accent"} data-standing-open={open.kind} onClick={go}>
    {session === undefined ? "Writer details" : "Respond"}</Button> : null;
}

/** The same words on a folded marker, a card and the foot of Comments. */
export function standingOf(chains: Chains | null, chain: ChainView): Standing {
  return chains ? standing(chains.host.review, chain, chains.returned.get(chain.n)) : { label: outcome(chain) };
}

function PrivateStatus({ chain, compact }: { chain: ChainView; compact?: boolean }) {
  const chains = useContext(ChainContext);
  const links = useContext(OpenTopic);
  const status = standingOf(chains, chain);
  const number = !aboutWhole(chain.anchor) && chain.entries.some(e => e.kind === "request") ? "Comment " + chain.n : undefined;
  const summary = !number && !compact && status.label === "Answered privately";
  const label = <span className={compact ? "sr-only" : status.warning ? "font-semibold text-warning" : "font-medium text-fg"} data-message-outcome>{status.label}</span>;
  return (
    <div className={cn("flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-fg-muted", !chain.ask?.clarification && "mr-auto")}>
      {status.spins && <Spinner aria-hidden className="size-3 self-center" />}
      {!summary && label}
      {status.note && <span data-standing-note>{status.note}</span>}
      {status.open && !chains?.settled && <OpenStanding open={status.open} />}
      <OriginLabel origin={chain.origin} chain={chain} label={summary ? label : number}>
        {links && chain.parts?.some(p => p.state === "open") && <Button type="button" size="xs" variant="ghost" className="justify-self-start"
          data-request-options onClick={() => links.topic(chain.n)}>Request options</Button>}
      </OriginLabel>
    </div>
  );
}

/** The other items the author's commits for a chain changed a file of, each of which opens its item. */
export function AlsoChanged({ chain }: { chain: ChainView }) {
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
