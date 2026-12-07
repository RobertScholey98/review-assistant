import { GitBranch } from "lucide-react";
import type { KeyboardEvent, RefObject } from "react";
import { Button } from "@/components/ui/button";
import { SubmitKey } from "@/components/ui/kbd";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { BlockedHint } from "@/components/ui/tooltip";
import type { ThreadMode } from "../core/types";

/** Ctrl+Enter (or Cmd+Enter) sends from a text box, wherever one is. */
export function sendOnChord(e: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>, send: () => void): void {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
    e.preventDefault();
    send();
  }
}

/**
 * Where a new thread works. With no checkout holding the tip branch, only a worktree thread can start, so the switch is
 * off and says why.
 */
export function ModeSwitch({ mode, onMode, tip, tipCheckout }: { mode: ThreadMode; onMode: (mode: ThreadMode) => void; tip: string; tipCheckout: string | null }) {
  const options = [
    { value: "worktree" as const, label: "Own worktree", hint: `A new git worktree branched from ${tip}, so threads on other items can run at once` },
    { value: "tip" as const, label: "Tip branch", hint: tipCheckout === null ? undefined : `Works on ${tip} itself, in ${tipCheckout}` },
  ];
  if (tipCheckout === null) {
    return (
      <BlockedHint label={`No checkout has ${tip} out, so a thread can only work in its own worktree`} side="top" className="flex shrink-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring" data-mode-blocked>
        <div aria-disabled="true" inert className="opacity-60">
          <Segmented aria-label="Where the thread works" fit="content" itemData="thread-mode" value="worktree" onValueChange={() => {}} options={options} />
        </div>
      </BlockedHint>
    );
  }
  return <Segmented aria-label="Where the thread works" fit="content" itemData="thread-mode" value={mode} onValueChange={onMode} options={options} />;
}

/**
 * The thread composer: what the user wants, where the thread works, and Start thread. It replaces the published guide's
 * "Note for Claude" box and its Needs change button: a note sat in the guide until an agent read it, and a thread
 * starts an agent on it at once. On a settled review it is off, and its button says why.
 */
export function Composer({
  field,
  value,
  onChange,
  placeholder,
  mode,
  onMode,
  tip,
  tipCheckout,
  busy,
  onSend,
  label = "Start thread",
  optional = false,
  settled = false,
}: {
  field?: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  mode: ThreadMode;
  onMode: (mode: ThreadMode) => void;
  tip: string;
  tipCheckout: string | null;
  /** A start is on its way to the server. */
  busy: boolean;
  onSend: () => void;
  label?: string;
  /** A thread that needs no words from the user, such as one that covers new files. */
  optional?: boolean;
  /** True on a settled review, where no thread starts until the user brings it back. */
  settled?: boolean;
}) {
  const blocked = busy || settled || (!optional && value.trim() === "");
  const send = () => {
    if (!blocked) onSend();
  };
  return (
    <div className="flex min-w-0 flex-wrap items-end gap-2" data-composer>
      <Textarea
        ref={field}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => sendOnChord(e, send)}
        placeholder={placeholder}
        aria-label={placeholder}
        rows={1}
        disabled={settled}
        className="max-h-shot min-h-7 min-w-popover-sm flex-1 basis-0 resize-none overflow-y-auto py-1"
        data-composer-field
      />
      {settled ? (
        <BlockedHint label="This review is settled. Bring it back to start a thread." side="top" className="ml-auto flex shrink-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring" data-composer-settled>
          <Button variant="outline" disabled data-start-thread>
            {label}
          </Button>
        </BlockedHint>
      ) : (
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <GitBranch aria-hidden className="size-3.5 text-fg-muted" />
          <ModeSwitch mode={mode} onMode={onMode} tip={tip} tipCheckout={tipCheckout} />
          <SubmitKey disabled={blocked}>
            <Button variant="outline" disabled={blocked} onClick={send} data-start-thread>
              {busy && <Spinner data-icon="inline-start" aria-hidden />}
              {label}
            </Button>
          </SubmitKey>
        </div>
      )}
    </div>
  );
}
