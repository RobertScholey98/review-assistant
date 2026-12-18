import * as React from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { cn } from "cn"
import { XIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Hint } from "@/components/ui/tooltip"
import { overlaySurface } from "@/components/ui/overlay"

function Dialog({ ...props }: DialogPrimitive.Root.Props) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

/**
 * A panel over the window: the overlay surface, centred. `page` is as large as the window allows up to 960 by 720, such
 * as Settings; `form` is 560 wide and as tall as its fields; `confirm` is 440 wide and as tall as its words. The scrim
 * fades the app behind it in the window's own colour, so it dims in dark and pales in light rather than greying both.
 * Escape and a click on the scrim close it, as the close button does.
 */
const SIZE = {
  page: "h-[min(720px,calc(100svh-96px))] w-[min(960px,calc(100vw-64px))]",
  // A form to fill in and send, as tall as its fields, such as New review.
  form: "h-auto max-h-[calc(100svh-96px)] w-[min(560px,calc(100vw-64px))]",
  // A question to answer before something that is hard to take back, such as Settle and Delete.
  confirm: "h-auto max-h-[calc(100svh-96px)] w-[min(440px,calc(100vw-64px))]",
} as const

function DialogContent({ className, children, size = "page", ...props }: DialogPrimitive.Popup.Props & { size?: keyof typeof SIZE }) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Backdrop
        data-slot="dialog-overlay"
        className="fixed inset-0 z-popover bg-app/65 motion-safe:transition-opacity motion-safe:duration-150 motion-safe:data-ending-style:opacity-0 motion-safe:data-starting-style:opacity-0 supports-backdrop-filter:backdrop-blur-xs"
      />
      <DialogPrimitive.Popup
        data-slot="dialog-content"
        className={cn(
          overlaySurface({ tone: "dialog" }),
          "fixed top-1/2 left-1/2 z-popover flex -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden",
          SIZE[size],
          className
        )}
        {...props}
      >
        {children}
      </DialogPrimitive.Popup>
    </DialogPrimitive.Portal>
  )
}

/** The dialog's title row: its title, then any actions, then the close button, over a rule. */
function DialogHeader({ heading, children }: { heading: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div data-slot="dialog-header" className="flex min-h-12 shrink-0 items-center gap-2 border-b border-border py-1.5 pr-2 pl-4">
      <DialogPrimitive.Title className="mr-auto min-w-0 text-lg font-semibold tracking-tight wrap-anywhere">{heading}</DialogPrimitive.Title>
      {children}
      <Hint label="Close" shortcut="Esc" side="bottom">
        <DialogPrimitive.Close render={<Button variant="ghost" size="icon" aria-label="Close" data-dialog-close />}>
          <XIcon />
        </DialogPrimitive.Close>
      </Hint>
    </div>
  )
}

/** The paragraph that says what the dialog asks. It is the dialog's accessible description, which a screen reader reads out as the dialog opens. */
function DialogDescription({ ...props }: DialogPrimitive.Description.Props) {
  return <DialogPrimitive.Description data-slot="dialog-description" {...props} />
}

/** The dialog's words, which scroll when the window is too short for them. */
function DialogBody({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-body" className={cn("grid min-h-0 gap-3 overflow-y-auto overscroll-contain p-4 text-sm", className)} {...props} />
}

/** The dialog's last row, over a rule: its buttons at the right, the one that dismisses first. */
function DialogFooter({ children }: { children: React.ReactNode }) {
  return (
    <div data-slot="dialog-footer" className="flex shrink-0 flex-wrap items-center justify-end gap-1.5 border-t border-border bg-canvas/70 px-4 py-3">
      {children}
    </div>
  )
}

export { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader }
