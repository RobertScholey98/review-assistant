import { deliveryFor, type RetryTarget } from "./feedback/commentDelivery";
import { batchQuestions, SharedQuestions, sharingLabel } from "./feedback/SharedQuestions";
import { Prose } from "./page";
import { BatchPlan } from "./document/BatchPlan";
import { ChevronDown, CircleAlert, Clock, History, ListChecks, RotateCw, Send, X, type LucideIcon } from "lucide-react";
import { useContext, useEffect, useRef, useState, useSyncExternalStore, type ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { Count } from "@/components/ui/count";
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from "@/components/ui/popover";
import { BlockedHint, Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import { roundRetries } from "../core/machines";
import type { ChainEntry, ChainN, ItemId, ReviewView, RoundChain } from "../core/types";
import { retryBlocked, roundGroups, roundsLook, underwayLine, underwayRounds, underwayTitle, type RoundsLook } from "./chainPage";
import { useBusy, useSay } from "./hooks";
import { TONE_TEXT, type Tone } from "./status";
import type { Api } from "./api";
import { activityWaiting, pendingEntries, retryPlanning, writeBlocked, type Target } from "./progress/model";
import { ModelPreferences } from "./planning/ModelPicker";
import { agentLabel, progressLabel, providerName } from "./progress/labels";
import { appearsActive } from "./progress/session";
import { commentLabel, requestOutcome, workTitle } from "./progress/work";
import { checkBatch, useBatch } from "./progress/useBatch";
import type { Act } from "./api";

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
export function RetryButton({ name, blocked = null, target, retry, ...props }: { target: RetryTarget; name: string; blocked?: string | null; retry: () => Promise<unknown> } & ComponentProps<typeof Button>) {
  const delivery = deliveryFor(target.review);
  const busy = useSyncExternalStore(delivery.subscribe, () => delivery.retrying(target));
  const button = (
    <Button size="xs" aria-label={`Retry ${name}`} disabled={busy || blocked !== null} onClick={() => void delivery.retry(target, retry)} {...props}>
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

/** The menu scrolls as a whole. Leave each pending request readable before
 * the user chooses to send, even when its item can no longer be opened. */
function RoundRow({ row, onOpen, onTakeOut, outcome, requests = 1, pending = false, entries }: {
  row: RoundChain & { seq?: number | null };
  entries?: readonly ChainEntry[];
  outcome?: string;
  requests?: number;
  pending?: boolean;
  onOpen: (() => void) | null;
  onTakeOut?: () => Promise<unknown>;
}) {
  const [busy, run] = useBusy();
  const excerpt = <span className={pending ? "min-w-0 font-normal whitespace-pre-wrap wrap-anywhere" : "line-clamp-2 min-w-0 wrap-anywhere"} data-round-words><Prose text={row.words} /></span>;
  const identity = row.seq != null ? commentLabel({ chain: row.chain, seq: row.seq }) : undefined;
  const words = identity || outcome ? <span className="grid min-w-0 gap-0.5">
    <span className="text-xs font-normal text-fg-muted">{[identity, outcome].filter(Boolean).join(" · ")}</span>
    {excerpt}
  </span> : excerpt;
  const withdraw = requests > 1 ? "Take all " + requests + " pending requests in this conversation out of the round" : undefined;
  return (
    <li className={pending ? "flex min-w-0 flex-wrap items-start gap-1" : "flex min-w-0 items-center gap-1"} data-round-row={row.chain} data-chain-state={row.state}>
      {onOpen === null ? (
        <span className="flex min-w-0 flex-1 px-2 py-1 text-fg-muted">
          {words}
        </span>
      ) : (
        <Button variant="ghost" size="choice" className="min-w-0 flex-1" onClick={onOpen} data-round-open>
          {words}
        </Button>
      )}
      {onTakeOut !== undefined && (
        <Hint label={withdraw ?? "Take out of the round. Its words stay as a comment"} side="left">
          <Button variant="ghost" size={withdraw ? "xs" : "icon-xs"} aria-label={withdraw ?? `Take "${row.words}" out of the round`} disabled={busy} onClick={() => void run(onTakeOut)} data-round-take-out>
            <X aria-hidden />{withdraw && "Take out all " + requests}
          </Button>
        </Hint>
      )}
      {entries && row.seq != null && <div className="min-w-0 basis-full px-2 pb-1 empty:hidden">
        <SharedQuestions entries={entries} before={row.seq} />
      </div>}
    </li>
  );
}

/** Requests and Activity stay at the right edge when a private batch is ready to send. */
export function RoundsControls({ review, act, onChain, api, onRefresh, onActivity }: {
  review: ReviewView; act: Act; api?: Api; onRefresh?: () => void;
  onActivity?: (target?: Target) => void;
  onChain: (item: ItemId | null, chain: ChainN) => void;
}) {
  const menu = useRef<HTMLButtonElement>(null);
  const [planning, plan] = useState<string>();
  const operation=useRef<{key:string;id:string}|null>(null);
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState("");
  const { busy: sending, blocked, send: run } = useBatch(review);
  const [say, live] = useSay("data-rounds-live");
  const settled = review.review.settledAt !== null;
  const pending: readonly (RoundChain & { seq?: number | null })[] = pendingEntries(review);
  const requests = pending.length;
  const shared = batchQuestions(review, pending);
  const sharing = sharingLabel(shared);
  const activity = onActivity ? (target?: Target) => {
    setOpen(false);
    onActivity(target);
  } : undefined;
  const logs = open
    ? new Map([...review.chains, ...review.itemChains].map(chain => [chain.n, chain])) : undefined;
  const withdraw = async (chain: ChainN) => {
    setProblem("");
    const expected = logs?.get(chain)?.expected;
    if (expected && await act({ kind: "withdraw_chain", chain, expected })) return;
    setProblem("Could not withdraw the requests. Check the latest messages and try again.");
    onRefresh?.();
  };
  const counts = new Map<ChainN, number>();
  for (const row of pending) counts.set(row.chain, (counts.get(row.chain) ?? 0) + 1);
  const labelRow = (row: RoundChain) => ({ ...row, words: progressLabel(row.words) });
  const underway = underwayRounds(review);
  const look = roundsLook(underway, settled);
  const routing = review.batchPlanning;
  const models = useContext(ModelPreferences)?.settings.allowedWriters;
  const providers = [...new Set(models?.map(model => providerName(model.provider)))].join(" or ");
  const planner = routing?.state === "planning" ? routing.agent : review.orchestrator;
  const failed = routing?.state === "failed";
  const retry = retryPlanning(review);
  const retryAll = retry && !retry.only && !retry.plan;
  const decisions = [...review.chains,...review.itemChains].reduce((sum,c)=>{
    const active=c.parts?.filter(p=>p.state==="open")??[];
    if(active.length) return sum+active.filter(p=>["done","legacy","cancelled"].includes(p.delivery)).length;
    return sum+Number(c.state==="waiting" || !!c.ask?.clarification);
  },0);
  const waiting = activity && !settled ? activityWaiting(review)+decisions : 0;
  const running = activity ? review.sessions?.filter(appearsActive).length ?? 0 : 0;
  const detail = waiting ? waiting + (waiting === 1 ? " needs input" : " need input") : running ? running + " running" : "";
  const recovery = underway.some(round => roundRetries(round.status) && !review.coordination?.assignments.some(a => a.round === round.n));
  const showBatch = !activity || requests > 0 || failed || recovery || !!problem;
  const glyph = TRIGGER_LOOK[failed ? "retry" : look.kind];
  const activityButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!showBatch && open) {
      setOpen(false);
      activityButton.current?.focus({ preventScroll: true });
    }
  }, [showBatch, open]);
  const menuName = activity ? `Requests · ${requests} pending` : `Requested changes: ${requests} to send`;
  /** A row opens its chain on its item, or on the overview for a chain about the whole review. A removed item's chain has no page. */
  const opener = (row: RoundChain) => {
    const item = row.item;
    if (item !== null && item.title === null) return null;
    return () => {
      setOpen(false);
      onChain(item?.id ?? null, row.chain);
    };
  };
  const send = (guidance?: string, original?: typeof retry) =>
    run(async (key) => {
      setProblem("");
      if (api) {
        const message = await checkBatch(api, review.review.id, key);
        if (message) {
          setProblem(message);
          setOpen(true);
          onRefresh?.();
          return false;
        }
      }
      const draft=JSON.stringify([key,guidance,original]);
      if(operation.current?.key!==draft) operation.current={key:draft,id:crypto.randomUUID()};
      const accepted = await act({...(original ?? {kind:"send_round",...(guidance ? {plan:guidance} : {})}),
        batchToken:review.batchToken,operation:operation.current.id});
      if(accepted) operation.current=null;
      if (accepted) say("Planning requests. Follow progress in Activity.");
      return accepted;
    });
  const planToken = api?.advice && requests > 0 && !blocked && review.batchToken;
  const label = (
    <>
      {!activity && !sharing && <Send aria-hidden />}
      {retryAll ? <span>Retry</span> : sending ? <span>Sending…</span> : <span>Send{!activity && !sharing && <span data-send-detail> changes</span>}</span>}
      <Count className="text-accent-fg" data-send-count>
        {requests}
      </Count>
      {sharing && <span data-send-private className="tabular-nums">+ {shared.length} private</span>}
    </>
  );
  const sendName = retryAll ? "Retry planning" + (sharing ? " and share " + sharing + " with writers" : "") : sharing
    ? `${sending ? "Sending" : "Send"} ${requests} pending ${requests === 1 ? "request" : "requests"} and share ${sharing} with writers`
    : `${sending ? "Sending" : "Send changes"} ${requests}`;
  const sendButton = blocked === null ? (
    <Hint side="left" label={failed ? routing.problem + " Open the Send menu for details." : sharing
      ? `Writers can read ${sharing}. Review them in the Send menu.`
      : planner ? "Plan with " + agentLabel(planner) + ". " + (providers ? providers + " can receive assignments and commit locally." : "Writers can commit locally.") : activity ? "Send all pending requests to writers for local changes"
        : "Send this round to the review’s author"}>
      <Button variant="accent" aria-busy={sending} aria-label={sendName} disabled={sending} onClick={() => {
        // A private batch loses its Send button once accepted.
        setOpen(false);
        (activity ? activityButton : menu).current?.focus({ preventScroll: true });
        void send(undefined, retryAll ? retry : undefined);
      }} data-send-changes>
        {label}
      </Button>
    </Hint>
  ) : (
    <BlockedHint label={blocked} side="left" data-send-blocked>
      <Button variant="accent" aria-label={sendName} disabled data-send-changes>
        {label}
      </Button>
    </BlockedHint>
  );
  return (
    <div className="flex shrink-0 items-center gap-1" data-rounds>
      {api && planning && <BatchPlan api={api} review={review} batch={planning} returnTo={menu} close={()=>plan(undefined)} busy={sending}
        send={async words => {plan(undefined); await send(words);}} />}
      {showBatch && <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setProblem(""); }}>
        <div role="group" aria-label={menuName} data-request-controls
          className={activity && !requests ? "flex items-center" : "flex items-center rounded-md bg-card ring-1 ring-border-strong"}>
          {activity && requests > 0 && sendButton}
          <Hint label={activity ? planToken ? "Review requests or add guidance" : "Review requests and work underway" : "Requested changes, and the rounds underway"} side="left">
            <PopoverTrigger
              render={
                <Button ref={menu} variant="ghost" size="icon"
                  aria-label={`${menuName}, ${failed ? "planning failed" : look.name}`} data-rounds-menu={glyph.tone ?? "none"}>
                  {activity && requests > 0 ? <ChevronDown aria-hidden /> :
                    <glyph.icon aria-hidden className={glyph.tone === null ? undefined : TONE_TEXT[glyph.tone]} />}
                </Button>
              }
            />
          </Hint>
          {!activity && sendButton}
        </div>
        <PopoverContent size={activity && requests ? "lg" : "md"} align="end" data-rounds-popup>
          <PopoverHeader heading={activity && requests ? `${requests} pending ${requests === 1 ? "request" : "requests"}` : "Requested changes"} description={(review.ownership === "peer" ? "Feedback stays private. Copy it from Activity when ready."
              : sharing ? `Writers can commit locally and read ${sharing}.`
              : requests ? "The orchestrator checks requests against open work. Writers can commit locally."
                : "Writers can commit fixes locally. Open Activity to follow their work.")} />
          {!!requests && planner && review.ownership !== "peer" && (
            <p className="text-xs text-fg-muted wrap-anywhere" data-batch-orchestrator>
              Review orchestrator · {agentLabel(planner)}
              {providers && <span className="block" data-batch-writers>Writers · {providers}</span>}
            </p>
          )}
          {failed && <p role="alert" className="text-warning wrap-anywhere" data-planning-error>Planning stopped. {progressLabel(routing.problem)}</p>}
          {retry && !retryAll && !blocked && (
            <Button variant="outline" disabled={sending} data-retry-plan onClick={() => { setOpen(false); void send(undefined, retry); }}>
              <RotateCw aria-hidden />{retry.only ? "Retry only comment " + retry.only.chain : "Retry with your plan"}
            </Button>
          )}
          {planToken && <Button size="choice" data-plan-first disabled={sending} onClick={() => {setOpen(false);plan(planToken);}}>
            <ListChecks aria-hidden />Add guidance<span className="ml-auto text-xs text-fg-muted">Draft a plan first</span>
          </Button>}
          {problem && <p role="alert" className="text-warning wrap-anywhere">{progressLabel(problem)}</p>}
          {!!requests && blocked && <p className={routing?.state === "planning" ? "text-fg-muted" : "text-warning wrap-anywhere"}>{blocked}</p>}
          {requests === 0 && underway.length === 0 && (
            <p className="text-xs text-fg-muted" data-rounds-empty>
              {"Choose Comment on an item, describe the change and select Add to pending. You can send related requests together."}
            </p>
          )}
          {roundGroups(pending).map((group) => (
            <section key={group.key} className="grid min-w-0 shrink-0 gap-1" data-round-group={group.key}>
              <h3 className="flex min-w-0 text-xs font-semibold text-fg-muted" data-round-group-title>
                <Truncate>{progressLabel(group.title)}</Truncate>
              </h3>
              <ul className="grid min-w-0 gap-0.5">
                {group.chains.map((row, index) => {
                  const count = counts.get(row.chain) ?? 1;
                  const last = group.chains[index + 1]?.chain !== row.chain;
                  return <RoundRow key={row.chain + "/" + (row.seq ?? index)} requests={count} row={row} pending
                    entries={review.ownership === "peer" ? undefined : logs?.get(row.chain)?.entries}
                    onOpen={opener(row)} onTakeOut={settled || !last ? undefined : () => withdraw(row.chain)} />;
                })}
              </ul>
            </section>
          ))}
          {underway.length > 0 && (
            <section className="-mx-3 grid min-w-0 gap-3 border-t border-fg/10 px-3 pt-3" data-underway>
              <h3 className="text-sm font-semibold">Underway</h3>
              {underway.map((round) => {
                const groups = review.coordination?.assignments.filter((a) => a.round === round.n) ?? [];
                const active = groups.filter((a) => !["cancelled", "done"].includes(a.state));
                const summary = [...new Set((active.length ? active : groups).map((a) => workTitle(review, a)))].join(" · ");
                return (
                  <div key={round.n} tabIndex={-1} className="grid min-w-0 gap-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" data-underway-round={round.n} data-round-kind={round.kind} data-round-status={round.status.kind}>
                    <div className="flex min-w-0 items-center gap-2">
                      <p className="min-w-0 flex-1 text-sm">
                        <span className="font-medium" data-underway-title>
                          {underwayTitle(round)}
                        </span>
                        <span className="text-fg-muted" data-underway-line>
                          {" · "}
                          {summary || ((round.status.kind === "lost") ? "Writer session unavailable" : underwayLine(round))}
                        </span>
                      </p>
                      {!settled && !groups.length && roundRetries(round.status) && (
                        <RetryButton
                          target={{ review: review.review.id, kind: "retry_round", round: round.n }}
                          name={`round ${round.n}`}
                          blocked={retryBlocked(round.kind, review.review.tip, review.tipCheckout) ?? (round.kind === "tighten" ? null : writeBlocked(review))}
                          retry={async () => {
                            if (!(await act({ kind: "retry_round", round: round.n }))) return;
                            say(`${underwayTitle(round)} was sent again.`);
                            // Retry goes once the round is at work again, so its row keeps the focus.
                            document.querySelector<HTMLElement>(`[data-underway-round="${round.n}"]`)?.focus();
                          }}
                          data-round-retry
                        />
                      )}
                    </div>
                    {!!groups.length && (activity ? <div className="grid min-w-0 gap-1" data-round-next>
                      {groups.map(a => <Button key={a.id} variant="ghost" size="choice" data-round-work={a.id}
                        onClick={() => activity({ kind: "assignment", id: a.id })}>
                        <History aria-hidden />{groups.length === 1 ? "View work" : workTitle(review, a)} · {a.requests.length} {a.requests.length === 1 ? "request" : "requests"}
                      </Button>)}
                    </div> : <p className="text-xs text-fg-muted" data-round-next>
                      Open Activity to inspect each request group and resume unfinished work.
                    </p>)}
                    {!groups.length && round.status.kind === "unsent" && (
                      <p className="text-xs text-danger wrap-anywhere" data-underway-reason>
                        {progressLabel(round.status.error)}
                      </p>
                    )}
                    {round.chains.length > 0 && (
                      <ul className="grid min-w-0 gap-0.5">
                        {round.chains.map((row) => {
                          const entries = groups.flatMap(a => a.requests.filter(r => r.review === review.review.id && r.chain === row.chain));
                          return entries.length ? entries.map(r => <RoundRow key={r.chain + "/" + r.seq} row={{ ...row, seq: r.seq, words: r.text }}
                            outcome={r.outcome ? requestOutcome(r) : undefined} onOpen={opener(row)} />) : <RoundRow key={row.chain} row={labelRow(row)} onOpen={opener(row)} />;
                        })}
                      </ul>
                    )}
                  </div>
                );
              })}
            </section>
          )}
          {activity && <Button variant="ghost" size="choice" onClick={() => activity()} data-rounds-activity>
            <History aria-hidden />Open Activity
          </Button>}
        </PopoverContent>
      </Popover>}
      {activity ? (
        <Hint label={waiting ? "Activity needs your input" : "Follow work in Activity"} side="left">
          <Button ref={activityButton} variant="ghost" onClick={() => activity()} aria-label={detail ? "Activity · " + detail : "Activity"} aria-haspopup="dialog" data-activity-open>
            {waiting ? <CircleAlert className="text-warning" aria-hidden /> : <History aria-hidden />}
            <span>Activity</span>
            {detail && <span className="text-xs tabular-nums" data-activity-count>· {detail}</span>}
          </Button>
        </Hint>
      ) : null}
      {live}
    </div>
  );
}
