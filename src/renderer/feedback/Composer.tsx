import { LockKeyhole } from "lucide-react";
import { useContext, useState } from "react";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { LearnIntegration } from "../learning/integration";
import { routeWords } from "../../core/learning/intent";
import type { Access } from "../../core/learning/types";
import type { ReviewView } from "../../core/types";
import type { CommentIntent } from "./conversation";

const choices = [
  { value: "auto", label: "Auto", hint: "Ask for clarification before making uncertain changes" },
  { value: "read-only", label: "Read-only", hint: "Only investigate, even if the comment asks for a change" },
  { value: "change", label: "Change", hint: "Treat this comment as an explicit request to edit code" },
] as const;

export function CommentActions({ review, access, select, text, followsReply, sending, send, id }: {
  review: ReviewView;
  access: Access;
  select: (value: Access) => void;
  text: string;
  followsReply: boolean;
  sending: boolean;
  send: (intent: CommentIntent) => void;
  id: string;
}) {
  const peer = review.ownership === "peer";
  const route = routeWords(text, peer ? "read-only" : access, followsReply);
  const change = route.kind === "change";
  const pending = review.rounds.open.length > 0;
  const disabled = sending || !text.trim();
  const hint = peer ? "Private investigation only. You can preview feedback before copying it."
    : access === "read-only" ? "Read-only. No changes will be requested."
    : change && followsReply ? "Sending shares this conversation with the agent making the fix." + (pending ? " Send changes includes the whole pending batch." : "")
    : change ? pending ? "Other requests are pending. Send the batch from Send changes." : "Send now starts work. Add to pending waits for the next batch."
    : !text.trim() ? "Questions stay read-only. Unclear requests get a clarification."
    : route.kind === "clarify" ? "I’ll ask for clarification first. No changes will be made." : "Read-only answer · No code changes";
  return (
    <div className="grid min-w-0 gap-2" data-private-comment={peer ? "read-only" : access} data-route={route.kind}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {peer ? <span className="flex items-center gap-1.5 text-xs text-fg-muted"><LockKeyhole className="size-3.5" />Read-only</span> :
          <Segmented<Access> aria-label="Comment access" itemData="comment-access" fit="content" options={choices} value={access} onValueChange={select} />}
        <div className="ml-auto flex flex-wrap justify-end gap-1.5">
          {change && <Button size="xs" disabled={disabled} onClick={() => send({ access, now: false })} data-add-pending>Add to pending</Button>}
          <Button size="xs" variant="accent" disabled={disabled || (change && pending)} onClick={() => send({ access, now: change })} data-send-now>
            {sending ? "Sending…" : "Send now"}
          </Button>
        </div>
      </div>
      <p id={id} className="text-xs text-fg-muted" data-comment-hint>{hint}</p>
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
