import { CircleAlert, Clock, ListChecks, RotateCw, Send, X, type LucideIcon } from "lucide-react";
import { useState, type ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { Count } from "@/components/ui/count";
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from "@/components/ui/popover";
import { BlockedHint, Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import { roundRetries } from "../core/machines";
import type { ChainN, ItemId, ReviewView, RoundChain } from "../core/types";
import { roundBlocked, roundGroups, roundsLook, sendBlocked, underwayLine, type RoundsLook } from "./chainPage";
import { useBusy, useSay } from "./hooks";
import { TONE_TEXT, type Tone } from "./status";
import type { Act } from "./Threads";

/** Each look's glyph and hue, so the trigger's state is not told by colour alone. */
const TRIGGER_LOOK: Record<RoundsLook["kind"], { readonly icon: LucideIcon; readonly tone: Tone | null }> = {
  retry: { icon: CircleAlert, tone: "warning" },
  underway: { icon: Clock, tone: "info" },
  idle: { icon: ListChecks, tone: null },
};

/**
 * Retry for a round or a chain's Ask that was not sent, stopped, failed or was lost, named with what it sends again. It is
 * off while its send is on its way and, with a hint, when `blocked` says why.
 */
export function RetryButton({ name, blocked = null, retry, ...props }: { name: string; blocked?: string | null; retry: () => Promise<unknown> } & ComponentProps<typeof Button>) {
  const [busy, run] = useBusy();
  const button = (
    <Button size="xs" aria-label={`Retry ${name}`} disabled={busy || blocked !== null} onClick={() => void run(retry)} {...props}>
      <RotateCw aria-hidden />
      Retry
    </Button>
  );
  return blocked === null ? (
    button
  ) : (
    <BlockedHint label={blocked} side="left" data-retry-blocked>
      {button}
    </BlockedHint>
  );
}

/** One chain of a round: the start of the request, which opens the chain on its item, and for the open round, Take out. */
function RoundRow({ row, onOpen, onTakeOut }: { row: RoundChain; onOpen: (() => void) | null; onTakeOut?: () => Promise<unknown> }) {
  const [busy, run] = useBusy();
  return (
    <li className="flex min-w-0 items-center gap-1" data-round-row={row.chain} data-chain-state={row.state}>
      {onOpen === null ? (
        <span className="flex min-w-0 flex-1 px-2 py-1 text-fg-muted" data-round-words>
          <Truncate>{row.words}</Truncate>
        </span>
      ) : (
        <Button variant="ghost" size="choice" className="min-w-0 flex-1" onClick={onOpen} data-round-open data-round-words>
          <Truncate>{row.words}</Truncate>
        </Button>
      )}
      {onTakeOut !== undefined && (
        <Hint label="Take out of the round. Its words stay as a comment" side="left">
          <Button variant="ghost" size="icon-xs" aria-label={`Take "${row.words}" out of the round`} disabled={busy} onClick={() => void run(onTakeOut)} data-round-take-out>
            <X aria-hidden />
          </Button>
        </Hint>
      )}
    </li>
  );
}

/**
 * The header's way to send the user's requests: a dropdown of the open round's chains and the rounds underway, then
 * Send changes, which sends the open round to the review's author. It is the last control before the window's buttons.
 */
export function RoundsControls({ review, act, onChain }: { review: ReviewView; act: Act; onChain: (item: ItemId, chain: ChainN) => void }) {
  const [open, setOpen] = useState(false);
  const [sending, run] = useBusy();
  const [say, live] = useSay("data-rounds-live");
  const { rounds } = review;
  const settled = review.review.settledAt !== null;
  const requests = rounds.open.length;
  const blocked = sendBlocked({ settled, requests, tip: review.review.tip, tipCheckout: review.tipCheckout });
  const retryBlocked = roundBlocked(review.review.tip, review.tipCheckout);
  const look = roundsLook(rounds.underway, settled);
  const glyph = TRIGGER_LOOK[look.kind];
  const opener = (row: RoundChain) => {
    const item = row.item;
    if (item === null || item.title === null) return null;
    return () => {
      setOpen(false);
      onChain(item.id, row.chain);
    };
  };
  const send = () =>
    run(async () => {
      if (await act({ kind: "send_round" })) say("Your requests were sent to the author.");
    });
  const label = (
    <>
      <Send aria-hidden />
      Send changes
      <Count className="text-accent-fg" data-send-count>
        {requests}
      </Count>
    </>
  );
  return (
    <div className="flex shrink-0 items-center gap-1.5" data-rounds>
      <Popover open={open} onOpenChange={setOpen}>
        <Hint label="Requested changes, and the rounds underway" side="left">
          <PopoverTrigger
            render={
              <Button size="icon" aria-label={`Requested changes: ${requests} to send, ${look.name}`} data-rounds-menu={glyph.tone ?? "none"}>
                <glyph.icon aria-hidden className={glyph.tone === null ? undefined : TONE_TEXT[glyph.tone]} />
              </Button>
            }
          />
        </Hint>
        <PopoverContent size="md" align="end" data-rounds-popup>
          <PopoverHeader heading="Requested changes" description="Send changes sends these to the review's author as one round." />
          {requests === 0 && rounds.underway.length === 0 && (
            <p className="text-xs text-fg-muted" data-rounds-empty>
              Nothing is requested yet. Select words on an item, press Comment, and confirm with Request change. Each request waits here until you send it.
            </p>
          )}
          {roundGroups(rounds.open).map((group) => (
            <section key={group.key} className="grid min-w-0 gap-1" data-round-group={group.key}>
              <h3 className="flex min-w-0 text-xs font-semibold text-fg-muted" data-round-group-title>
                <Truncate>{group.title}</Truncate>
              </h3>
              <ul className="grid min-w-0 gap-0.5">
                {group.chains.map((row) => (
                  <RoundRow key={row.chain} row={row} onOpen={opener(row)} onTakeOut={settled ? undefined : () => act({ kind: "withdraw_chain", chain: row.chain })} />
                ))}
              </ul>
            </section>
          ))}
          {rounds.underway.length > 0 && (
            <section className="-mx-3 grid min-w-0 gap-3 border-t border-fg/10 px-3 pt-3" data-underway>
              <h3 className="text-sm font-semibold">Underway</h3>
              {rounds.underway.map((round) => (
                <div key={round.n} className="grid min-w-0 gap-1" data-underway-round={round.n} data-round-status={round.status.kind}>
                  <div className="flex min-w-0 items-center gap-2">
                    <p className="min-w-0 flex-1 text-sm">
                      <span className="font-medium">Round {round.n}</span>
                      <span className="text-fg-muted" data-underway-line>
                        {" · "}
                        {underwayLine(round)}
                      </span>
                    </p>
                    {!settled && roundRetries(round.status) && <RetryButton name={`round ${round.n}`} blocked={retryBlocked} retry={() => act({ kind: "retry_round", round: round.n })} data-round-retry />}
                  </div>
                  {round.status.kind === "unsent" && (
                    <p className="text-xs text-danger wrap-anywhere" data-underway-reason>
                      {round.status.error}
                    </p>
                  )}
                  <ul className="grid min-w-0 gap-0.5">
                    {round.chains.map((row) => (
                      <RoundRow key={row.chain} row={row} onOpen={opener(row)} />
                    ))}
                  </ul>
                </div>
              ))}
            </section>
          )}
        </PopoverContent>
      </Popover>
      {blocked === null ? (
        <Button variant="accent" disabled={sending} onClick={() => void send()} data-send-changes>
          {label}
        </Button>
      ) : (
        <BlockedHint label={blocked} side="left" data-send-blocked>
          <Button variant="accent" disabled data-send-changes>
            {label}
          </Button>
        </BlockedHint>
      )}
      {live}
    </div>
  );
}
