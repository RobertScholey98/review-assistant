import type { ReactNode } from "react"
import { AlertTriangle, CircleAlert, CircleCheck, Info, X, type LucideIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { overlaySurface } from "@/components/ui/overlay"

type Tone = "danger" | "success" | "info" | "warning"

/** Each tone's glyph, its ink, and its edge at 40%, as a strip of that tone has it. */
const TONE: Record<Tone, { readonly icon: LucideIcon; readonly ink: string; readonly edge: string }> = {
  danger: { icon: CircleAlert, ink: "text-danger", edge: "ring-danger/40" },
  success: { icon: CircleCheck, ink: "text-success", edge: "ring-success/40" },
  info: { icon: Info, ink: "text-info", edge: "ring-info/40" },
  warning: { icon: AlertTriangle, ink: "text-warning", edge: "ring-warning/40" },
}

/**
 * A failure notice on the shared overlay surface: a title naming what the user tried, then why it failed, in the danger
 * Callout's recipe (a danger title over a 12 px fg reason), so one failure reads one way across the window. It sits in a
 * ToastStack. Its edge takes the danger tone at 40%, as a
 * danger strip's does, so it reads as a failure over a dark frame and not by its icon alone. It stays
 * until the user closes it or the next call they make succeeds, so a notice that came while they looked elsewhere is still there.
 * The success tone, for a step whose result shows nowhere else such as a manual sync, swaps the danger hue for success.
 * The info tone is for news that is neither: something changed while the user looked elsewhere. The warning tone is for
 * news that puts something at risk. An `action` is the one way on from the notice, such as Undo, and sits before the close
 * button.
 */
function Toast({
  heading,
  message,
  onClose,
  tone = "danger",
  action,
}: {
  heading: string
  message: string
  onClose: () => void
  tone?: Tone
  action?: { readonly label: string; readonly run: () => void }
}) {
  const { icon: Icon, ink, edge } = TONE[tone]
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      data-slot="toast"
      data-open=""
      data-tone={tone}
      className={cn(overlaySurface(), "flex max-w-sm items-start gap-2 py-2 pr-1 pl-3 text-sm", edge)}
    >
      <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", ink)} />
      <div className="grid min-w-0 flex-1 gap-0.5 py-0.5">
        <p className={cn("font-medium", ink)} data-toast-title>{heading}</p>
        <p className="text-xs/relaxed whitespace-pre-line text-fg">{message}</p>
      </div>
      {action !== undefined && (
        <Button size="xs" onClick={action.run} data-toast-action>
          {action.label}
        </Button>
      )}
      <Button variant="ghost" size="icon-xs" aria-label="Close" onClick={onClose} data-toast-close>
        <X aria-hidden />
      </Button>
    </div>
  )
}

/**
 * Where the notices sit: the bottom right of the region that holds them, 16 px off the bottom and 16 px off the scrollbar
 * that region's scroller keeps at its right, so they never cover the Inspector or its feedback actions. They stack upward,
 * the newest lowest.
 */
function ToastStack({ children }: { children: ReactNode }) {
  return (
    <div data-slot="toast-stack" className="absolute right-[calc(var(--spacing-4)+var(--scrollbar))] bottom-4 z-toast grid justify-items-end gap-2">
      {children}
    </div>
  )
}

export { Toast, ToastStack }
