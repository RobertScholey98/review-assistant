import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

/** The actionable part of Activity, before the sources and run history. */
export const decisionSurface = "grid min-w-0 gap-2 rounded-lg border border-border-strong bg-canvas p-3 wrap-anywhere";

export function DecisionHeading({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return <span className="flex min-w-0 items-start gap-2 text-base font-semibold text-fg">
    <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
    <span className="min-w-0">{children}</span>
  </span>;
}

/** The whole row is one pressed button. A separate radio would add another tab stop. */
export function ChoiceMark({ selected }: { selected: boolean }) {
  return <span aria-hidden className={selected
    ? "mt-0.5 grid size-4 shrink-0 place-items-center self-start rounded-full border border-accent bg-accent"
    : "mt-0.5 size-4 shrink-0 self-start rounded-full border border-fg-muted group-hover/button:border-fg"}>
    {selected && <span className="size-1.5 rounded-full bg-accent-fg" />}
  </span>;
}
