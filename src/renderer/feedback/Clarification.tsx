import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { ChainView, ListedChain } from "../../core/types";
import { Prose } from "../page";
import { clarificationPair } from "./conversation";

/** Resolving applies to the entire conversation, including any other questions in it. */
export function DismissClarification({ chain, resolve }: {
  chain: ChainView | ListedChain;
  resolve: () => Promise<unknown>;
}) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const pending = clarificationPair(chain);
  if (!pending) return null;
  const cancel = () => {
    setConfirm(false);
    trigger.current?.focus();
  };
  return <>
    <Button ref={trigger} size="xs" variant="ghost" data-clarification-dismiss disabled={busy}
      aria-expanded={confirm} aria-controls={confirm ? id : undefined} onClick={() => setConfirm(!confirm)}>Dismiss…</Button>
    {confirm && <div id={id} className="order-last grid min-w-0 basis-full gap-1.5 rounded-md bg-muted p-2 text-xs"
      data-clarification-confirmation onKeyDown={e => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        e.preventDefault();
        if (!busy) cancel();
      }}>
      <span className="font-medium">Resolve this conversation without replying?</span>
      {pending.reply && <blockquote className="max-h-shot overflow-auto whitespace-pre-wrap text-fg-muted wrap-anywhere"><Prose text={pending.reply.text} /></blockquote>}
      <div className="flex flex-wrap justify-end gap-1.5">
        <Button autoFocus size="xs" variant="ghost" disabled={busy} onClick={cancel}>Cancel</Button>
        <Button size="xs" disabled={busy} data-clarification-confirm onClick={async () => {
          setBusy(true);
          try { await resolve(); } finally { setBusy(false); setConfirm(false); }
        }}>Dismiss and resolve</Button>
      </div>
    </div>}
  </>;
}
