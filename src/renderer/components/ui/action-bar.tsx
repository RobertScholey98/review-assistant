import type { ReactNode } from "react"
import { cn } from "cn"
import { overlaySurface } from "@/components/ui/overlay"

/** A raised group of persistent actions. Keep it in flow so a neighbouring
 * scroll pane can bring its last controls fully into view. */
export function ActionBar({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} data-slot="action-bar"
      className={cn(overlaySurface(), "mx-auto w-fit max-w-full rounded-xl p-1.5")}>
      {children}
    </div>
  )
}
