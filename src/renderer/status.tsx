import { Circle, CircleAlert, CircleCheck, CircleDashed, CircleDot, Contrast, FileQuestion, History, MessageCircle, MessageCircleQuestionMark, MessageCircleWarning, MessageSquareMore, MessageSquareReply, MessageSquareText, type LucideIcon } from "lucide-react";
import { cn } from "cn";
import { CHAIN_STATE_LABEL } from "../core/machines";
import type { ChainState, ItemListing, ItemStatus } from "../core/types";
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

/** One item's standing as a glyph and a hue. A thread outranks the user's verdict, as `itemStatus` orders them. */
export const STATUS: Record<ItemStatus, { readonly tone: Tone; readonly icon: LucideIcon }> = {
  failed: { tone: "danger", icon: CircleAlert },
  thread: { tone: "accent", icon: CircleDot },
  stale: { tone: "warning", icon: CircleDashed },
  approved: { tone: "success", icon: CircleCheck },
  behind: { tone: "warning", icon: History },
  commented: { tone: "accent", icon: MessageCircle },
  none: { tone: "muted", icon: Circle },
};

export function StatusMark({ status, className }: { status: ItemStatus; className?: string }) {
  const s = STATUS[status];
  return <s.icon aria-hidden className={cn("size-3.5 shrink-0", TONE_TEXT[s.tone], status === "none" && "opacity-60", className)} data-status-mark={status} />;
}

/** What an item's most pressing dive wants of the user: an answer, or a look at what went wrong. */
export type DiveMarkKind = NonNullable<ItemListing["dive"]>;

const DIVE_MARK: Record<DiveMarkKind, { readonly label: string; readonly tone: Tone; readonly icon: LucideIcon }> = {
  asking: { label: "A dive has a question", tone: "accent", icon: MessageCircleQuestionMark },
  trouble: { label: "A dive needs a look", tone: "warning", icon: MessageCircleWarning },
};

/** The most pressing mark among several items' dives: a question first, then trouble. */
export const firstDiveMark = (marks: readonly ItemListing["dive"][]): DiveMarkKind | null => (marks.includes("asking") ? "asking" : marks.includes("trouble") ? "trouble" : null);

/**
 * The mark of a dive that waits on the user, with its words for a screen reader. It sits beside an item's title and never
 * in place of its status mark, since a dive changes no item's status.
 */
export function DiveMark({ mark, className }: { mark: DiveMarkKind; className?: string }) {
  const m = DIVE_MARK[mark];
  return (
    <span className={cn("flex shrink-0 items-center", className)} data-dive-mark={mark}>
      <m.icon aria-hidden className={cn("size-3.5 shrink-0", TONE_TEXT[m.tone])} />
      <span className="sr-only">{m.label}</span>
    </span>
  );
}

/** Each state of a comment chain's hue and glyph, so no state is told by colour alone. */
export const CHAIN_LOOK: Record<ChainState, { readonly tone: Tone; readonly icon: LucideIcon }> = {
  open: { tone: "accent", icon: MessageSquareText },
  working: { tone: "info", icon: MessageSquareMore },
  waiting: { tone: "warning", icon: MessageSquareReply },
  approved: { tone: "success", icon: CircleCheck },
};

/** A chain's state as a tag, with its glyph and its word. */
export function ChainStateTag({ state }: { state: ChainState }) {
  const look = CHAIN_LOOK[state];
  return (
    <Tag tone={look.tone} data-chain-state={state}>
      <look.icon aria-hidden className="size-3" />
      {CHAIN_STATE_LABEL[state]}
    </Tag>
  );
}

/** A chain's state as its glyph alone, in its tone, beside words that name the state. */
export function ChainStateIcon({ state }: { state: ChainState }) {
  const look = CHAIN_LOOK[state];
  return <look.icon aria-hidden className={cn("size-3.5 shrink-0", TONE_TEXT[look.tone])} data-chain-state={state} />;
}

/**
 * The mark of an item with a chain whose reply waits on the user, with its words for a screen reader. It sits beside
 * the title as a dive's mark does, since a chain changes no item's status.
 */
export function ReplyMark({ className }: { className?: string }) {
  const look = CHAIN_LOOK.waiting;
  return (
    <span className={cn("flex shrink-0 items-center", className)} data-reply-mark>
      <look.icon aria-hidden className={cn("size-3.5 shrink-0", TONE_TEXT[look.tone])} />
      <span className="sr-only">A reply waits on you</span>
    </span>
  );
}

/** A changed file's standing, from the items that cover it. */
export const FILE_STATE: Record<FileState, { readonly label: string; readonly tone: Tone; readonly icon: LucideIcon }> = {
  approved: { label: "Every item approved", tone: "success", icon: CircleCheck },
  partial: { label: "Some items approved", tone: "warning", icon: Contrast },
  thread: { label: "An item is in a thread", tone: "accent", icon: CircleDot },
  stale: { label: "An item changed since you approved", tone: "warning", icon: CircleDashed },
  commented: { label: "An item is commented on", tone: "accent", icon: MessageCircle },
  uncovered: { label: "No item covers this", tone: "warning", icon: FileQuestion },
  none: { label: "Not reviewed", tone: "muted", icon: Circle },
};

export function fileApproval(state: FileState | undefined, covered = 0): {
  label: string; mark: "approved" | "partial" | undefined;
} {
  if (state === "approved") return { label: "File inspected", mark: state };
  if (state === "partial") return { label: "Partly approved", mark: state };
  if (state === "stale") return covered
    ? { label: "Changed since approval · Some blocks still approved", mark: "partial" }
    : { label: "Changed since approval", mark: undefined };
  return { label: "File not approved", mark: undefined };
}

export function FileMark({ state }: { state: FileState | undefined }) {
  // Keep filenames aligned when approving or undoing a block.
  if (!state || state === "none") return <span aria-hidden className="size-3.5 shrink-0" />;
  const s = FILE_STATE[state];
  return <s.icon aria-hidden className={cn("size-3.5 shrink-0", TONE_TEXT[s.tone], state === "partial" && "[&_path]:fill-current")} data-file-mark={state} />;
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
