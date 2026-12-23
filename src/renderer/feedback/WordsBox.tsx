import { useContext, useId, useLayoutEffect, useReducer, useRef, useState, type Ref } from "react";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "cn";
import { type ChainView } from "../../core/types";
import { CommentActions, composerField, composerSurface, useAccess } from "./Composer";
import { useComposerPosition } from "./position";
import { clarificationPair, directFollowUp, seenIn } from "./conversation";
import { chordOf, chainName, draftKey, type DraftFor } from "../chainPage";
import { Prose } from "../page";
import { sharedQuestions } from "./SharedQuestions";
import { type Refusal, refusedNotice, type Submission, ChainContext } from "./chainActions";

/**
 * Keep the draft across remounts and disable both actions while a submission is pending.
 */
export function WordsBox({
  draft,
  confirm,
  label,
  placeholder,
  activity=false,
  footer = false,
  chips = true,
  boxRef,
  grows = false,
  conversation = false,
  reveal = false,
  hint = null,
  describedBy,
  onEscape,
}: {
  draft: DraftFor;
  activity?:boolean;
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
  const delivery = chains?.delivery;
  useLayoutEffect(() => delivery?.draw(key), [delivery, key]);
  const line = useId();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const words = useRef<HTMLTextAreaElement | null>(null);
  useComposerPosition(words, key);
  const [inside, setInside] = useState(false);
  // An answer belongs to the writer who asked. The composer says so, and sending stays explicit.
  const answering = draft.kind === "chain" && chains?.returned.get(draft.n)?.kind === "question" &&
    !chains.settled && chains.host.review.ownership !== "peer";
  const { access, select, reset } = useAccess(chains?.drafts, key, answering ? "change" : "auto");
  const [seen] = useState(() => chains ? seenIn(chains.host.review) : undefined);
  if (chains === null) return null;
  const text = chains.drafts.get(key) ?? "";
  const sent = chains.sent.get(key);
  const sending = sent?.kind === "sending";
  const refused = sent?.kind === "refused" ? `${sent.refusal.title}. ${sent.refusal.why}` : null;
  const { review } = chains.host;

  const existing = draft.kind === "chain"
    ? review.chains.find((c) => c.n === draft.n) ?? review.itemChains.find((c) => c.n === draft.n)
    : undefined;
  const pending = existing ? clarificationPair(existing) : undefined;
  const said = !sending && text.trim() !== "";
  const write = (next: string) => {
    // The first word fixes where the draft goes, whatever arrives while it is being written.
    if (next.trim() && !text.trim() && access !== "auto") select(access);
    chains.delivery.write(key, next);
    if (next === "" && access === "change") reset();
    redraw();
  };
  const hold = (el: HTMLTextAreaElement | null) => {
    words.current = el;
    if (typeof boxRef === "function") boxRef(el);
    else if (boxRef != null) boxRef.current = el;
  };
  const send = async (as: Submission) => {
    if (!said) return;
    if (chains.drafts.get(key) !== text) {
      redraw();
      return;
    }
    // The button is about to switch off, so the caret goes to the box rather than fall to the page, where Esc would miss it.
    words.current?.focus({ preventScroll: true });
    const anchor=draft.kind==="chain"?existing?.anchor:draft;
    const item=anchor && anchor.kind!=="review" ? review.items.find(i=>i.id===anchor.item):undefined;
    const attempt=typeof as==="string"?undefined:chains.delivery.attempt(key,{
      ...(existing && as.access==="change" && as.now && {shared:sharedQuestions(existing.entries,Infinity).map(e=>e.seq)}),
      action:as.access+(as.now?"/send":"/save"),surface:activity?"activity":item?"item":"review",
      seen:"quote" in draft?seen:seenIn(review), revision:activity?undefined:item?.sourceRevision,
    });
    const accepted = await chains.delivery.submit(key, text,
      words => confirm(words, typeof as === "string" ? as : { ...as,...attempt }),
      refusal => chains.showNotice(refusedNotice(review.review.id, refusal, text.trim())),
    );
    if (accepted) reset();
  };
  const shown = !reveal || inside || text !== "" || sent !== undefined || answering;
  const described = [describedBy, pending?.reply ? line + "-clarification" : undefined, (shown ? line : undefined)].filter((id) => id !== undefined).join(" ") || undefined;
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
            void send({ access: as === "ask" ? "read-only" : access, now: as !== "ask" && directFollowUp(existing) });
          }}
          placeholder={pending ? "What should happen?" : answering ? "Answer the writer…" : placeholder}
          aria-label={pending ? "Reply to clarification" : answering ? "Your answer to the writer" : label}
          rows={1}
          readOnly={sending}
          aria-busy={sending || undefined}
          aria-describedby={described}
          className={cn(composerField, "max-h-shot overflow-y-auto", sending && "text-fg-muted",
            "min-h-8")}
          data-chain-words
        />
      </div>
      {shown && <CommentActions shortcuts review={review} access={access} select={select} text={text} conversation={existing} sending={sending} send={send} id={line} answering={answering} />}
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

/** The box for the user's next words in a chain. A settled review has none. */
export function NextWords({ chain, footer, chips, boxRef }: { chain: ChainView; footer?: boolean; chips?: boolean; boxRef?: Ref<HTMLTextAreaElement> }) {
  const chains = useContext(ChainContext);
  if (chains === null || chains.settled) return null;
  return <WordsBox draft={{ kind: "chain", n: chain.n }} confirm={(text, as) => chains.add(chain.n, text, as)} label={`Your next words on the ${chainName(chain)}`} placeholder={`Reply to Comment ${chain.n}…`} footer={footer} chips={chips} boxRef={boxRef} grows reveal={true} />;
}
