import {
  AlertTriangle,
  Circle,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleSlash,
  Clock,
  FileQuestion,
  MessageCircleQuestion,
  MessageSquareText,
  type LucideIcon,
} from "lucide-react";
import { cn } from "cn";
import { Spinner } from "@/components/ui/spinner";
import type { ItemStatus, ThreadPhaseKind } from "../core/types";
import type { FileState } from "./tree";

export type Tone = "accent" | "info" | "warning" | "danger" | "success" | "muted";

export const TONE_TEXT: Record<Tone, string> = {
  accent: "text-accent",
  info: "text-info",
  warning: "text-warning",
  danger: "text-danger",
  success: "text-success",
  muted: "text-fg-muted",
};

export const TONE_DOT: Record<Tone, string> = {
  accent: "bg-accent",
  info: "bg-info",
  warning: "bg-warning",
  danger: "bg-danger",
  success: "bg-success",
  muted: "bg-fg-muted",
};

/**
 * Each thread phase's short name, hue and glyph, the one table every surface reads. The accent is the agent at work, so
 * only `working` and its reply take it. A phase that waits on Rob takes a status hue. `spin` and `pulse` mark the two
 * phases that move on their own: a start that is in flight spins, a run that is working pulses, and nothing else moves,
 * so asking never looks like progress.
 */
export const PHASE: Record<ThreadPhaseKind, { readonly short: string; readonly tone: Tone; readonly icon: LucideIcon; readonly spin?: true; readonly pulse?: true }> = {
  starting: { short: "Starting", tone: "muted", icon: Clock, spin: true },
  start_failed: { short: "Couldn't start", tone: "danger", icon: CircleAlert },
  queued: { short: "Queued", tone: "muted", icon: Clock },
  working: { short: "Working", tone: "accent", icon: CircleDot, pulse: true },
  asking: { short: "Asking you", tone: "info", icon: MessageCircleQuestion },
  replied: { short: "Replied", tone: "accent", icon: MessageSquareText },
  failed: { short: "Run failed", tone: "danger", icon: CircleAlert },
  lost: { short: "Thread lost", tone: "warning", icon: AlertTriangle },
  closed: { short: "Closed", tone: "muted", icon: CircleSlash },
};

/** A dot that pulses, for the one phase that changes on its own while Rob watches. */
export function LiveDot({ tone, className }: { tone: Tone; className?: string }) {
  return (
    <span aria-hidden className={cn("relative grid size-3.5 shrink-0 place-items-center", className)} data-live-dot={tone}>
      <span className={cn("absolute size-2 animate-ping rounded-full opacity-60", TONE_DOT[tone])} />
      <span className={cn("size-1.5 rounded-full", TONE_DOT[tone])} />
    </span>
  );
}

/** A thread phase's glyph, in its hue: a spinner while starting, a pulsing dot while working, else its icon. */
export function PhaseMark({ phase, className }: { phase: ThreadPhaseKind; className?: string }) {
  const p = PHASE[phase];
  if (p.spin) return <Spinner aria-hidden className={cn("size-3.5 shrink-0", TONE_TEXT[p.tone], className)} data-phase-mark={phase} />;
  if (p.pulse) return <LiveDot tone={p.tone} className={className} />;
  return <p.icon aria-hidden className={cn("size-3.5 shrink-0", TONE_TEXT[p.tone], className)} data-phase-mark={phase} />;
}

/** One item's standing as a glyph and a hue. A thread's state outranks Rob's verdict, as `itemStatus` orders them. */
export const STATUS: Record<ItemStatus, { readonly short: string; readonly tone: Tone; readonly icon: LucideIcon; readonly pulse?: true }> = {
  failed: { short: "Thread failed", tone: "danger", icon: CircleAlert },
  asking: { short: "Asking you", tone: "info", icon: MessageCircleQuestion },
  working: { short: "Agent working", tone: "accent", icon: CircleDot, pulse: true },
  replied: { short: "Agent replied", tone: "accent", icon: MessageSquareText },
  stale: { short: "Changed", tone: "warning", icon: CircleDashed },
  approved: { short: "Approved", tone: "success", icon: CircleCheck },
  none: { short: "Not reviewed", tone: "muted", icon: Circle },
};

export function StatusMark({ status, className }: { status: ItemStatus; className?: string }) {
  const s = STATUS[status];
  if (s.pulse) return <LiveDot tone={s.tone} className={className} />;
  return <s.icon aria-hidden className={cn("size-3.5 shrink-0", TONE_TEXT[s.tone], status === "none" && "opacity-60", className)} data-status-mark={status} />;
}

/** A changed file's standing, from the items that cover it. */
export const FILE_STATE: Record<FileState, { readonly label: string; readonly tone: Tone; readonly icon: LucideIcon }> = {
  approved: { label: "Every item approved", tone: "success", icon: CircleCheck },
  partial: { label: "Some items approved", tone: "success", icon: CircleDashed },
  thread: { label: "An item is in a thread", tone: "accent", icon: CircleDot },
  stale: { label: "An item changed since you approved", tone: "warning", icon: CircleDashed },
  uncovered: { label: "No item covers this", tone: "warning", icon: FileQuestion },
  none: { label: "Not reviewed", tone: "muted", icon: Circle },
};

export function FileMark({ state, className }: { state: FileState; className?: string }) {
  const s = FILE_STATE[state];
  return <s.icon aria-hidden className={cn("size-3.5 shrink-0", TONE_TEXT[s.tone], state === "none" && "opacity-60", className)} data-file-mark={state} />;
}

/** A status tag beside a title: a hue's tint with its own ink, for the two or three words that say where something stands. */
const TAG: Record<Tone | "plain", string> = {
  accent: "bg-selected text-fg",
  info: "bg-info-subtle text-info",
  warning: "bg-warning-subtle text-warning",
  danger: "bg-danger-subtle text-danger",
  success: "bg-success-subtle text-success",
  muted: "bg-muted text-fg-muted",
  plain: "bg-muted text-fg-muted",
};

export function Tag({ tone = "plain", children, ...data }: { tone?: Tone | "plain"; children: React.ReactNode } & { [attr: `data-${string}`]: unknown }) {
  return (
    <span data-tint className={cn("inline-flex h-5 shrink-0 items-center gap-1 rounded-sm px-1.5 text-xs font-medium whitespace-nowrap", TAG[tone])} {...data}>
      {children}
    </span>
  );
}
