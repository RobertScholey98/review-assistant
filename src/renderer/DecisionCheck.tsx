import { ArrowRight, ArrowUpRight, FileCode2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import type { ChainN, ItemCheck, ItemId, ReviewView } from "../core/types";
import { plainProse } from "../core/voice";
import { approvalLabel } from "./document/coverage";

type Pending = { id: ItemId; title: string; check?: ItemCheck };

/** Mirror the server's distinction between a delivered answer and a decision the user still owes. */
function blockers(view: ReviewView | null, id: ItemId) {
  if (!(view != null)) return [];
  const linked=[...view.itemChains,...view.chains.map(c=>({...c,gone:false}))];
  return linked.flatMap(({ n, ask, entries, anchor, state, gone,parts }) => {
    const here=!gone && anchor.kind!=="review" && anchor.item===id;
    const active=parts?.find(p=>p.state==="open" && p.targets.some(t=>t.item===id));
    if (!active && (!here || state==="approved")) return [];
    const clarify = here && ask?.clarification;
    const request = entries.findLast(e => e.kind === "request" && (!parts || e.seq===active?.seq));
    const question = here ? entries.findLast(e => e.kind === "ask") : undefined;
    const reply = entries.at(-1);
    const reason = clarify ? "Needs your reply" : request ? "Unresolved change request" :
      question && (ask?.status.kind !== "answered" || reply?.kind !== "reply" || reply.by.kind !== "ask") ? "Awaiting an answer" : null;
    if (!reason) return [];
    const text = (clarify ? entries.find(e => e.seq === clarify.reply) : request ?? question)?.text ?? "";
    return [{ n, reason, text: plainProse(text).slice(0, 240) }];
  });
}

/** The item footer, shortcut and source annotations all ask about the same, exact comparison. */
export function useDecisionCheck(view: ReviewView | null) {
  const [pending, setPending] = useState<Pending | null>(null);
  const resolve = useRef<((token: string | null) => void) | null>(null);
  const answer = useCallback((token: string | null) => {
    resolve.current?.(token);
    resolve.current = null;
    setPending(null);
  }, []);
  useEffect(() => () => { resolve.current?.(null); resolve.current = null; }, []);
  const checkItem = useCallback(async (id: ItemId) => {
    const item = view?.items.find((i) => i.id === id);
    if (!item || (!item.reviewCheck && !blockers(view, id).length)) return undefined;
    if (resolve.current) return null;
    setPending({ id, title: item.title, check: item.reviewCheck });
    return new Promise<string | null>((done) => { resolve.current = done; });
  }, [view]);
  const present = pending && view?.items.find((item) => item.id === pending.id);
  return { pending, answer, checkItem, blocked: pending ? blockers(view, pending.id) : [],
    scope: view && present ? approvalLabel(view, present) : null,
    current: !!pending?.check && present?.reviewCheck?.token === pending.check.token };
}

type Props = ReturnType<typeof useDecisionCheck> & {
  inspect: (item: ItemId, path?: string) => void;
  conversation: (item: ItemId, chain: ChainN) => void;
};

export function DecisionCheck({ pending, current, answer, inspect, blocked, conversation, scope }: Props) {
  if (!pending) return null;
  const { id, check } = pending;
  const follow = (chain: ChainN) => {
    answer(null);
    conversation(id, chain);
  };
  const only = blocked.length === 1 ? blocked[0] : undefined;
  if (blocked.length || !check) return (
    <Dialog open onOpenChange={open => { if (!open) answer(null); }}>
      <DialogContent size="confirm" data-approval-blocked>
        <DialogHeader heading={blocked.length ? "Before you approve" : "Feedback updated"} />
        <DialogBody>
          <DialogDescription>
            {blocked.length ? "Open a conversation to review what’s still outstanding." : "Check the item again before approving."}
          </DialogDescription>
          {blocked.map(b => <Button key={b.n} variant="outline" size="choice" data-review-feedback={b.n}
            onClick={() => follow(b.n)}>
            <span className="grid min-w-0 flex-1 gap-1 text-left">
              <span>{b.reason}</span>
              <span className="line-clamp-3 font-normal whitespace-normal text-fg-muted wrap-anywhere">{b.text}</span>
            </span>
            <ArrowRight aria-hidden className="text-accent" />
          </Button>)}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => answer(null)}>Close</Button>
          {only && <Button variant="accent" onClick={() => follow(only.n)}>
            {only.reason === "Needs your reply" ? "Reply to question" : "Open conversation"} <ArrowRight aria-hidden />
          </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  const { outdated, changed, files, questions, tip } = check;
  const open = (path?: string) => {
    answer(null);
    inspect(id, path);
  };
  return (
    <Dialog open onOpenChange={(next) => { if (!next) answer(null); }}>
      <DialogContent size="confirm" data-decision-check>
        <DialogHeader heading={current ? "Before you approve" : "This item changed again"} />
        <DialogBody>
          <p className="font-medium wrap-anywhere">{plainProse(pending.title)}</p>
          <DialogDescription>
            {!current ? "Open the latest version to review it." : check.description ? check.description : outdated
              ? "The explanation was written for different code. Check the current implementation before accepting it."
              : changed ? "The implementation has changed since your last approval."
              : "The writer left a decision for you. You can respond on the item or accept the current approach."}
          </DialogDescription>
          {current && questions.length > 0 && (
            <ul className="grid list-disc gap-2 pl-4">
              {questions.map((q, i) => <li key={i} className="wrap-anywhere">{plainProse(q)}</li>)}
            </ul>
          )}
          {current && (changed || outdated) && files.length > 0 && (
            <div className="grid min-w-0 gap-1">
              <p className="text-xs text-fg-muted">Current files</p>
              {files.map((path) => (
                <Button key={path} variant="ghost" size="choice" onClick={() => open(path)} data-check-file={path}>
                  <FileCode2 aria-hidden /><span className="min-w-0 flex-1 font-mono wrap-anywhere">{path}</span>
                  <ArrowUpRight aria-hidden className="text-accent" />
                </Button>
              ))}
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          {current && <div className="mb-2 grid w-full gap-1 text-xs text-fg-muted">
            <p className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="text-sm font-medium text-fg">{scope?.detail}{scope?.files && " · " + scope.files}</span>
              <span>Approval at <code>{tip.slice(0, 8)}</code></span>
            </p>
            {questions.length > 0 && <p>Approving accepts the approach for the questions above.</p>}
            <p>{scope?.kind === "explanation" ? "Approving this explanation leaves all code approvals unchanged."
              : "Other code changes need a separate file or block decision."}</p>
          </div>}
          <Button variant="accent" onClick={() => open()} data-inspect-item>Review item</Button>
          {current && <Button variant="outline" onClick={() => answer(check.token)} data-confirm-approval>Approve item</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
