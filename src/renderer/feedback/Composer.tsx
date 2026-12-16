import { LockKeyhole } from "lucide-react";
import { useContext, useState } from "react";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { LearnIntegration } from "../learning/integration";
import { routeWords } from "../../core/learning/intent";
import type { Access } from "../../core/learning/types";
import type { ChainView, ReviewView } from "../../core/types";
import type { CommentIntent } from "./conversation";

const choices = [
  { value: "auto", label: "Auto", hint: "Ask for clarification before making uncertain changes" },
  { value: "read-only", label: "Read-only", hint: "Only investigate, even if the comment asks for a change" },
  { value: "change", label: "Change", hint: "Treat this comment as an explicit request to edit code" },
] as const;

export function CommentActions({ review, access, select, text, conversation, sending, send, id }: {
  review: ReviewView;
  access: Access;
  select: (value: Access) => void;
  text: string;
  conversation?: Pick<ChainView, "entries">;
  sending: boolean;
  send: (intent: CommentIntent) => void;
  id: string;
}) {
  const peer = review.ownership === "peer";
  const followsReply = conversation?.entries.some((e) => e.kind === "reply");
  const route = routeWords(text, peer ? "read-only" : access, followsReply);
  const change = route.kind === "change";
  const pending = review.rounds.open.length > 0;
  const disabled = sending || !text.trim();
  const hint = peer ? "Private investigation only. You can preview feedback before copying it."
    : access === "read-only" ? "Read-only. No changes will be requested."
    : change ? (conversation
      ? "The agent making the fix will see this request, its source and all earlier messages here, including private answers. Notes and Learn stay private."
      : pending ? "Add this change to the pending requests." : "Send now starts work. Add to pending saves the request for later.") +
      (pending ? " Use Send changes to send all pending requests." : "")
    : !text.trim() ? "Questions stay read-only. Unclear requests get a clarification."
    : route.kind === "clarify" ? "The assistant will ask what you mean before any change is requested." : "Read-only answer · No code changes";
  return (
    <div className="grid min-w-0 gap-2" data-private-comment={peer ? "read-only" : access} data-route={route.kind}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {peer ? <span className="flex items-center gap-1.5 text-xs text-fg-muted"><LockKeyhole className="size-3.5" />Read-only</span> :
          <div inert={sending} className="min-w-0 max-w-full"><Segmented<Access> fit="content" aria-label="Comment access" itemData="comment-access" options={choices} value={access} onValueChange={select} /></div>}
        <div className="ml-auto flex flex-wrap justify-end gap-1.5">
          {change && <Button size="xs" aria-describedby={id} aria-keyshortcuts="Control+Enter Meta+Enter" disabled={disabled} onClick={() => send({ access, now: false })} data-add-pending>Add to pending</Button>}
          <Button size="xs" variant="accent" aria-describedby={id} aria-keyshortcuts={change ? undefined : "Control+Enter Meta+Enter"} disabled={disabled || (change && pending)} onClick={() => send({ access, now: change })} data-send-now>
            {sending ? "Sending…" : "Send now"}
          </Button>
        </div>
      </div>
      <p id={id} role="status" className="text-xs text-fg-muted wrap-anywhere" data-comment-hint>{hint}</p>
    </div>
  );
}

// The same draft may move between a card and a marker. Keep its access with it.
const modes = new WeakMap<Map<string, string>, Map<string, Access>>();
export function useAccess(drafts: Map<string, string> | undefined, key: string) {
  const [, update] = useState(0);
  const { memory } = useContext(LearnIntegration);
  const settings = () => (memory?.fields.commentAccess ?? {}) as Record<string, unknown>;
  const saved = drafts?.has(key) && settings()[key];
  if (drafts && !modes.has(drafts)) modes.set(drafts, new Map());
  const map = drafts && modes.get(drafts);
  const select = (value: Access) => {
    if (value === "auto") map?.delete(key);
    else map?.set(key, value);
    if (memory) {
      const next = { ...settings() };
      if (value === "auto") delete next[key];
      else next[key] = value;
      memory.patch({ commentAccess: next });
    }
    update((n) => n + 1);
  };
  return [map?.get(key) ?? (saved === "read-only" || saved === "change" ? saved : "auto"), select] as const;
}
