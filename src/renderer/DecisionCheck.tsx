import { FileCode2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import type { ItemCheck, ItemId, ReviewView } from "../core/types";
import { plainProse } from "../core/voice";

type Pending = { id: ItemId; title: string; check: ItemCheck };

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
    if (!item?.reviewCheck) return undefined;
    if (resolve.current) return null;
    setPending({ id, title: item.title, check: item.reviewCheck });
    return new Promise<string | null>((done) => { resolve.current = done; });
  }, [view]);
  const present = pending && view?.items.find((item) => item.id === pending.id);
  return { pending, answer, checkItem, current: !!pending && present?.reviewCheck?.token === pending.check.token };
}

type Props = ReturnType<typeof useDecisionCheck> & {
  inspect: (item: ItemId, path?: string) => void;
};

export function DecisionCheck({ pending, current, answer, inspect }: Props) {
  if (!pending) return null;
  const { id, check } = pending;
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
            {!current ? "Open the latest version to review it." : outdated
              ? "The explanation was written for different code. Check the current implementation before accepting it."
              : changed ? "The implementation has changed since your last approval."
              : "The writer left a decision for you. You can respond on the item or accept the current approach."}
          </DialogDescription>
          {current && questions.length > 0 && (
            <ul className="grid gap-2 border-l-2 border-accent pl-3">
              {questions.map((q, i) => <li key={i} className="wrap-anywhere">{plainProse(q)}</li>)}
            </ul>
          )}
          {current && (changed || outdated) && files.length > 0 && (
            <div className="grid min-w-0 gap-1">
              <p className="text-xs text-fg-muted">Current files at <code>{tip.slice(0, 8)}</code></p>
              {files.map((path) => (
                <Button key={path} variant="ghost" size="choice" onClick={() => open(path)} data-check-file={path}>
                  <FileCode2 aria-hidden /><span className="min-w-0 flex-1 font-mono wrap-anywhere">{path}</span>
                </Button>
              ))}
            </div>
          )}
          {current && <p className="text-xs text-fg-muted">
            Approving confirms the code at <code>{tip.slice(0, 8)}</code>{questions.length ? " and accepts the approach for the questions above" : ""}.
            {outdated && " Any changes outside the cited lines still need a file or block decision."}
          </p>}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={() => open()} data-inspect-item>Review item</Button>
          {current && <Button onClick={() => answer(check.token)} data-confirm-approval>Approve current code</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
