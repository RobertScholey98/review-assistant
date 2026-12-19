import "./composer.css";
import { ArrowUp, LockKeyhole, PenLine } from "lucide-react";
import { useContext, useState, type ReactNode } from "react";
import { Kbd } from "@/components/ui/kbd";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { Segmented } from "@/components/ui/segmented";
import { confirmShortcut } from "../navigation/keys";
import { LearnIntegration } from "../learning/integration";
import { providerName } from "../progress/labels";
import { routeWords } from "../../core/learning/intent";
import type { Access } from "../../core/learning/types";
import type { ChainView, ReviewView } from "../../core/types";
import { SharedQuestions } from "./SharedQuestions";
import { directFollowUp, type CommentIntent } from "./conversation";

// Context, editable text and actions share a focus boundary in every placement.
export const composerSurface = "grid min-w-0 gap-2 rounded-xl bg-card p-2 ring-1 ring-border-strong focus-within:ring-2 focus-within:ring-ring";
export const composerField = "min-w-0 resize-none border-0 bg-transparent px-0 py-1 md:text-base";

/** Keep the destination on the left and submission on the right. Narrow cards
 * can move the submission controls together to a second row. */
export function ComposerActions({ lead, children }: { lead?: ReactNode; children: ReactNode }) {
  return <div className="flex min-w-0 flex-wrap items-center gap-1.5" data-composer-actions>
    {lead}
    <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5">{children}</div>
  </div>;
}

/** A review comment always joins the pending batch. Private discussion lives in Chat. */
export function PendingComment({ id, text, sending, add, conversation }: {
  id: string; text: string; sending: boolean; add: () => void; conversation?: Pick<ChainView, "entries">;
}) {
  return <>
    {conversation && <SharedQuestions entries={conversation.entries} before={Infinity} />}
    <ComposerActions lead={<span id={id} className="text-xs text-fg-muted">For the writer · Send when ready</span>}>
      <Hint label="Add to the next batch without starting work" side="top" shortcut={confirmShortcut}>
        <Button variant="accent" size="xs" disabled={sending || !text.trim()} data-chain-confirm data-add-pending
          aria-keyshortcuts="Control+Enter Meta+Enter" onClick={add}>{sending ? "Adding…" : "Add to pending"}</Button>
      </Hint>
    </ComposerActions>
  </>;
}

const choices = [
  { value: "auto", label: "Auto", hint: "Ask for clarification before making uncertain changes" },
  { value: "read-only", label: "Read-only", hint: "Only investigate, even if the comment asks for a change" },
  { value: "change", label: "Change", hint: "Treat this comment as an explicit request to edit code" },
] as const;

export function CommentActions({ review, access, select, text, conversation, sending, send, id, shortcuts }: {
  review: ReviewView;
  access: Access;
  select: (value: Access) => void;
  text: string;
  conversation?: Pick<ChainView, "entries">;
  /** Show the shortcut only when the host field handles it. */
  shortcuts?: boolean;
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
  const provider = review.agent ? providerName(review.agent.provider) : "Review";
  const audience = change ? provider + " writer · " + writer : provider + " · Private · Read-only";
  const scope = change
    ? [conversation && "Sending shares earlier messages and private answers.",
        pending ? "Use Send to send them together."
          : direct ? "Start work sends only this request. Other requests wait."
          : "Save for later or start work now."].filter(Boolean).join(" ")
    : peer ? "The author won’t see your question or answer."
    : [route.kind === "clarify" && "Clarify first.",
        conversation && "Includes earlier messages.",
        "Sending a change later shares this conversation with the writer."].filter(Boolean).join(" ");
  const action = change ? "Start work" : route.kind === "clarify" && text.trim() ? "Clarify" : review.agent ? "Ask " + provider : "Ask privately";
  const addFirst = change && !direct;
  const key = shortcuts ? confirmShortcut : undefined;
  const keys = shortcuts ? "Control+Enter Meta+Enter" : undefined;
  const idle = !peer && !text.trim() && access === "auto";
  return (
    <div className="grid min-w-0 gap-1.5" data-private-comment={peer ? "read-only" : access} data-route={route.kind}>
      <div id={id} role="status" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-fg-muted wrap-anywhere empty:hidden" data-comment-hint data-idle={idle || undefined}>
        {(!idle || shortcuts) && <>
          <div className="flex items-center gap-1 font-medium text-fg">
            {change ? <PenLine className="size-3" aria-hidden /> : <LockKeyhole className="size-3" aria-hidden />}
            {idle ? provider : audience}
          </div>
          <p>{sending ? (change ? "Submitting request…" : "Sending privately…") : idle ? "Questions are private. Sent requests go to the writer." : scope}</p>
        </>}
      </div>
      {change && conversation && <SharedQuestions entries={conversation.entries} before={Infinity} />}
      <ComposerActions lead={!peer && <div inert={sending} className="min-w-0 max-w-full overflow-x-auto">
        <Segmented<Access> fit="content" aria-label="Comment access" itemData="comment-access" options={choices} value={access} onValueChange={select} />
      </div>}>
        {addFirst && key && <Kbd disabled={disabled}>{key}</Kbd>}
        {change && <Hint side="bottom" label="Add to the next batch without starting work" shortcut={addFirst ? key : undefined}>
          <Button variant={direct ? "ghost" : "accent"} aria-describedby={id} aria-keyshortcuts={addFirst ? keys : undefined}
            disabled={disabled} onClick={() => send({ access, now: false })} data-add-pending>Add to pending</Button>
        </Hint>}
        {!addFirst && key && <Kbd disabled={disabled}>{key}</Kbd>}
        <Hint side="bottom" label={change ? "Start work on this request only" : "Ask without changing code"} shortcut={addFirst ? undefined : key}>
          <Button variant={addFirst ? "outline" : "accent"} aria-describedby={id} aria-keyshortcuts={addFirst ? undefined : keys}
            disabled={disabled || (change && pending)} onClick={() => send({ access, now: change })} data-send-now>
            {!change && <ArrowUp aria-hidden />}{action}
          </Button>
        </Hint>
      </ComposerActions>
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
