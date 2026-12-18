import { useContext, useState } from "react";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { LearnIntegration } from "../learning/integration";
import { providerName } from "../progress/labels";
import { routeWords } from "../../core/learning/intent";
import type { Access } from "../../core/learning/types";
import type { ChainView, ReviewView } from "../../core/types";
import { directFollowUp, type CommentIntent } from "./conversation";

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
  const direct = directFollowUp(conversation);
  const pending = !direct && review.rounds.open.length > 0;
  const disabled = sending || !text.trim();
  const writer = review.agent?.access === "write" ? "Full access" : review.agent?.access === "read-only" ? "Read-only" : review.agent ? "Ask first" : "Access unknown";
  const provider = review.agent ? providerName(review.agent.provider) : "";
  const hint = change ? "Change request · " + writer
    : peer ? "Private · Read-only"
    : access === "read-only" ? "Read-only · No code changes"
    : !text.trim() ? ""
    : route.kind === "clarify" ? "Read-only · Clarify before requesting changes" : "Read-only · Answer only";
  const history = conversation && text.trim() && (change
    ? "The writer can read earlier messages and private answers."
    : "Includes earlier messages in this conversation.");
  return (
    <div className="grid min-w-0 gap-1.5" data-private-comment={peer ? "read-only" : access} data-route={route.kind}>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {!peer && <div inert={sending} className="min-w-0 max-w-full overflow-x-auto">
          <Segmented<Access> fit="content" aria-label="Comment access" itemData="comment-access" options={choices} value={access} onValueChange={select} />
        </div>}
        <div className="ml-auto flex flex-wrap justify-end gap-1">
          {change && <Button size="xs" variant={direct ? "outline" : "accent"} aria-describedby={id} aria-keyshortcuts={direct ? undefined : "Control+Enter Meta+Enter"} disabled={disabled} onClick={() => send({ access, now: false })} data-add-pending>Add to pending</Button>}
          <Button size="xs" variant={change && !direct ? "ghost" : "accent"} aria-describedby={id} aria-keyshortcuts={change && !direct ? undefined : "Control+Enter Meta+Enter"} disabled={disabled || (change && pending)} onClick={() => send({ access, now: change })} data-send-now>
            {sending ? "Sending…" : route.kind === "clarify" && text.trim() ? "Clarify" : "Send now"}
          </Button>
        </div>
      </div>
      <p id={id} role="status" className="text-xs text-fg-muted wrap-anywhere empty:hidden" data-comment-hint>
        {hint && [provider, hint, history].filter(Boolean).join(" · ")}
      </p>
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
