import { ChevronDown, ChevronRight, PenLine, X } from "lucide-react";
import { useContext, useId, useLayoutEffect, useRef, type ComponentProps, type FocusEvent, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { OverlayPanel } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import { cn } from "cn";
import { type ChainView } from "../../core/types";
import { plainProse } from "../../core/voice";
import { useConversationSpace } from "./position";
import { aboutWhole, chainName, draftKey, type SelectionAnchor } from "../chainPage";
import { FromDiff, useCaret, useLeft, type Place } from "../Selection";
import { Prose } from "../page";
import { CHAIN_LOOK, TONE_TEXT } from "../status";
import { type Refusal, type Submission, ChainContext } from "./chainActions";
import { WordsBox, NextWords } from "./WordsBox";
import { focusClarification, ChainHead, GoneLine, RoundLine, AskLine, ChainWords, standingOf } from "./ChainEntries";

/** Escape in a box or a card tucks it away or closes it, and goes no further, so the viewer beside the page stays open. */
export const onEscape = (close: () => void) => (e: KeyboardEvent<HTMLElement>) => {
  if (e.key !== "Escape" || !e.currentTarget.contains(e.target as Node)) return;
  e.stopPropagation();
  close();
};

/** The comment box that is open: what its chain would be about, where it sits, and what takes the focus back once it is tucked away. */
export type Box = { readonly id: number; readonly about: SelectionAnchor; readonly at: Place; readonly surface: HTMLElement | null; readonly back: HTMLElement | null };

/**
 * The box a comment starts in, at the selection it quotes. It is a dialog that is not modal, named Comment and
 * described by the quote. Esc, the tuck button and a press outside tuck it away, and its words wait.
 */
export function CommentBox({ open, onConfirm, onTuck }: { open: Box; onConfirm: (text: string, as: Submission) => Promise<Refusal | null>; onTuck: () => void }) {
  const id = useId();
  const [heading, quote] = [`${id}-heading`, `${id}-quote`];
  const { ref: panel, left, maxWidth } = useLeft(open.at.x, 0);
  useConversationSpace(panel, open.at.top, left !== null && !open.surface && !!(true));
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
export type Paints = { readonly onFocus: () => void; readonly onBlur: (e: FocusEvent<HTMLElement>) => void };

/**
 * A chain's card over the content, which its marker opens. It opens under the words it quotes, as the comment box does,
 * so they stay in sight, or under its marker when the page doesn't draw them. It is a dialog that is not modal. Esc and
 * a press outside close it, and its box's words wait. Opened from its marker it puts the caret in its box. Opened to be
 * read, from another page or a notice, or with no box, it takes the focus itself.
 */
export function ChainCard({ chain, at, gone, caret, paints, onClose }: { chain: ChainView; at: Place; gone: boolean; caret: boolean; paints: Paints; onClose: () => void }) {
  const id = useId();
  const heading = `${id}-heading`;
  const { ref: panel, left, maxWidth } = useLeft(at.x, 0);
  const placed = left !== null;
  const box = useRef<HTMLTextAreaElement>(null);
  useConversationSpace(panel, at.top, placed && !!(true));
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
          <h2 id={heading} className={"sr-only"}>
            Comment
          </h2>
        }
      >
        <CloseButton onClose={onClose} />
      </ChainHead>
      <GoneLine gone={gone} />
      <RoundLine chain={chain} />
      <AskLine chain={chain} />

      <ChainWords chain={chain} />
      <NextWords chain={chain} footer boxRef={box} />
    </OverlayPanel>
  );
}

/** Where a chain sits: level with its quote, at the top of its section, or at the top of Comments when the page no longer draws its section. */
export type Spot = { readonly top: number; readonly at: "quote" | "section" | "gone" };

/**
 * A chain's marker, which opens its card: on the content's edge, or in the margin for an approved chain. Its name says
 * the chain's state and the words it quotes. Only a marker on the edge opens a dialog.
 */
export function ChainMarker({ chain, at, open, dialog, onToggle }: { chain: ChainView; at: Spot["at"] | undefined; open: boolean; dialog: boolean; onToggle: () => void }) {
  const look = CHAIN_LOOK[chain.state];
  const chains = useContext(ChainContext);

  const status = standingOf(chains, chain);
  const state = status.label;
  const name = `${state} ${chainName(chain)}`;
  const draft = chains?.drafts.get(draftKey({ kind: "chain", n: chain.n }));
  if (!dialog && !aboutWhole(chain.anchor)) {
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
          {status.spins && <Spinner aria-hidden className="size-3 self-center" />}
          <span className={status.warning ? "font-semibold text-warning" : undefined}>{state}</span>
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
    <Button variant="outline" size="icon-xs" aria-label={draft ? "Draft · " + name : name} aria-expanded={open} aria-haspopup={dialog ? "dialog" : undefined} onClick={onToggle} data-chain-marker={chain.n} data-chain-state={chain.state} data-marker-at={at}>
      {draft ? <PenLine aria-hidden className="text-accent" /> : <look.icon aria-hidden className={TONE_TEXT[look.tone]} />}
    </Button>
  );
}

/**
 * A chain on a selection as its card in the margin. An approved chain's card, which its marker opened, closes with Esc
 * and its close button.
 */
export function ChainItem({ chain, onClose, chips, gone = false, className, ...props }: { chain: ChainView; onClose?: () => void; chips?: boolean; gone?: boolean } & ComponentProps<"li">) {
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

      <ChainWords chain={chain} />
      <NextWords chain={chain} chips={chips} />
    </li>
  );
}
