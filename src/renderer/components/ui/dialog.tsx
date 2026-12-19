import * as React from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { cn } from "cn"
import { XIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { ResizeHandle } from "@/components/ui/resize-handle"
import { Hint } from "@/components/ui/tooltip"
import { overlaySurface } from "@/components/ui/overlay"
import { useWindowWidth } from "@/hooks/use-mobile"
import { useOwnerWindow, usePopupContainer } from "@/hooks/use-owner-window"
import { front, mainWindow, working } from "@/panes/windows"
import { writingTrack } from "@/hooks/use-pane-width"

function Dialog({ ...props }: DialogPrimitive.Root.Props) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

/**
 * Default sizes for centred dialogs. Review progress and verification use the
 * same modal focus scope, with a full-height sheet alongside the document.
 */
const SIZE = {
  page: "h-[min(720px,calc(100svh-96px))] w-[min(960px,calc(100vw-64px))]",
  // A form to fill in and send, as tall as its fields, such as New review.
  form: "h-auto max-h-[calc(100svh-96px)] w-[min(560px,calc(100vw-64px))]",
  // A question to answer before something that is hard to take back, such as Settle and Delete.
  confirm: "h-auto max-h-[calc(100svh-96px)] w-[min(440px,calc(100vw-64px))]",
} as const

// Only the outermost tool borrows space. A sharing preview uses its parent's
// edge, including a note opened from Status, without another layer of tint.
type MountPanel = (trigger: Element | null, document: Document) => () => void
const WritingPanel = React.createContext<MountPanel | null>(null)
const ParentDialog = React.createContext<"sheet" | "centre" | null>(null)

function WritingTrack({ mount, learn }: { mount: MountPanel; learn: boolean }) {
  const { view, document } = useOwnerWindow()
  // Capture the opener before a field's autoFocus runs in this commit.
  const [trigger] = React.useState(() => document.activeElement)
  const windowWidth = useWindowWidth(view)
  const [dragged, resize] = React.useState<number>()
  const { width, limits } = writingTrack(windowWidth, learn, dragged)

  // A controlled dialog (e.g. Reminder) can exist while closed. Only the
  // mounted portal owns a track. Its two sides share one measured width.
  React.useLayoutEffect(() => mount(trigger, document), [mount, trigger, document])
  React.useLayoutEffect(() => {
    document.body.style.setProperty("--writing-width", width + "px")
    return () => { document.body.style.removeProperty("--writing-width") }
  }, [width, document])
  if (!limits) return null
  return <ResizeHandle edge="left" aria-label="Writing panel width" value={width}
    {...limits} onValueChange={resize} />
}

/**
 * A dialog that belongs to the whole app opens over the main window, whichever window asked for it. It comes forward
 * with its dialog, so the press that opened it is never answered behind the reviewer's back.
 */
function ComeForward() {
  const owner = useOwnerWindow()
  React.useEffect(() => { if (owner === mainWindow && working() !== owner) front(owner) }, [owner])
  return null
}

function DialogContent({ className, children, size = "page", ...props }: DialogPrimitive.Popup.Props & { size?: keyof typeof SIZE }) {
  const mount = React.useContext(WritingPanel)
  const parent = React.useContext(ParentDialog)
  const writing = !!mount && parent !== "centre" && (
    "data-question-thread" in props || "data-learn-dialog" in props || "data-private-note" in props || "data-reminder-form" in props ||
    "data-feedback-preview" in props || "data-proposal" in props || "data-reading-feedback" in props
  )
  const sheet = writing || "data-review-status" in props || "data-verify" in props
  const container = usePopupContainer()
  return (
    <DialogPrimitive.Portal container={container}>
      <DialogPrimitive.Backdrop
        data-slot="dialog-overlay"
        data-sheet={sheet || undefined}
        data-inherit-sheet={writing && parent === "sheet" || undefined}
        className={cn(
          "fixed inset-0 z-popover motion-safe:transition-opacity motion-safe:duration-150 motion-safe:data-ending-style:opacity-0 motion-safe:data-starting-style:opacity-0",
          sheet ? "bg-shade" : "bg-app/80"
        )}
      />
      <DialogPrimitive.Popup
        data-slot="dialog-content"
        data-writing-sheet={writing ? parent ? "nested" : "root" : undefined}
        // Selection actions never take focus. Let the workspace restore the
        // actual origin instead of a previously focused, unrelated command.
        finalFocus={writing && !parent ? false : undefined}
        className={cn(
          overlaySurface({ tone: "dialog" }),
          "fixed z-popover flex flex-col overflow-hidden",
          sheet
            ? "review-sheet inset-y-0 right-0 max-w-full rounded-none"
            : ["top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2", SIZE[size]],
          className
        )}
        {...props}
      >
        <ComeForward />
        <ParentDialog.Provider value={sheet ? "sheet" : "centre"}>{children}</ParentDialog.Provider>
        {writing && !parent && <WritingTrack mount={mount} learn={"data-learn-dialog" in props || "data-question-thread" in props} />}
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
      {/* A tooltip opened on keyboard focus would consume the dialog's first Escape. */}
      <Hint label="Close" shortcut="Esc" side="bottom" hoverOnly>
        <DialogPrimitive.Close render={<Button variant="ghost" size="icon" aria-label="Close" aria-keyshortcuts="Escape" data-dialog-close />}>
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

export { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, WritingPanel }
