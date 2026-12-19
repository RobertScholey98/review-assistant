import { useContext, useId, useReducer, useRef, useState, type Ref } from "react";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "cn";
import { type ChainView } from "../../core/types";
import { CommentActions, PendingComment, composerField, composerSurface, useAccess } from "./Composer";
import { useComposerPosition } from "./position";
import { clarificationPair, directFollowUp, seenIn } from "./conversation";
import { chordOf, chainName, draftKey, type DraftFor, type Press } from "../chainPage";
import { Prose } from "../page";
import { type Refusal, type Submission, ChainContext } from "./chainActions";

/**
 * Keep the draft across remounts and disable both actions while a submission is pending.
 */
export function WordsBox({
  draft,
  confirm,
  label,
  placeholder,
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

  const existing = draft.kind === "chain"
    ? review.chains.find((c) => c.n === draft.n) ?? review.itemChains.find((c) => c.n === draft.n)
    : undefined;
  // Keep the reply path for clarifications and previously saved private conversations.
  const pendingOnly = (review.ownership !== "peer") &&
    (!existing || existing.entries.some(entry => entry.kind === "request"));
  const pending = existing ? clarificationPair(existing) : undefined;
  const said = !sending && text.trim() !== "";
  const can: Record<Press, boolean> = { ask: said, request: said };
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
    if (!refusal) select("auto");
    // The words go from the drafts before the page draws again, so whichever box shows them by then is empty.
    if (refusal === null) chains.drafts.delete(key);
    chains.setSent(key, refusal === null ? null : { kind: "refused", refusal });
  };
  const shown = !reveal || inside || text !== "" || sent !== undefined;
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
            if (pendingOnly) { if (as === "request") void send({ access: "change", now: false }); }
            else void send({ access: as === "ask" ? "read-only" : access, now: as !== "ask" && directFollowUp(existing) });
          }}
          placeholder={pending ? "What should happen?" : pendingOnly && draft.kind !== "chain" && !(draft.kind === "section" && draft.section === "needs") ? "Describe a change for the writer…" : placeholder}
          aria-label={pending ? "Reply to clarification" : label}
          rows={1}
          readOnly={sending}
          aria-busy={sending || undefined}
          aria-describedby={described}
          className={cn(composerField, "max-h-shot overflow-y-auto", sending && "text-fg-muted",
            false,
            "min-h-8")}
          data-chain-words
        />
      </div>
      {pendingOnly ? shown && (
        <PendingComment id={line} text={text} sending={sending} conversation={existing}
          add={() => void send({ access: "change", now: false })} />
      ) : (
        shown && <CommentActions shortcuts review={review} access={access} select={select} text={text} conversation={existing} sending={sending} send={send} id={line} />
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

/** The box for the user's next words in a chain. A settled review has none. */
export function NextWords({ chain, footer, chips, boxRef }: { chain: ChainView; footer?: boolean; chips?: boolean; boxRef?: Ref<HTMLTextAreaElement> }) {
  const chains = useContext(ChainContext);
  if (chains === null || chains.settled) return null;
  return <WordsBox draft={{ kind: "chain", n: chain.n }} confirm={(text, as) => chains.add(chain.n, text, as)} label={`Your next words on the ${chainName(chain)}`} placeholder={`Reply to Comment ${chain.n}…`} footer={footer} chips={chips} boxRef={boxRef} grows reveal={true} />;
}
