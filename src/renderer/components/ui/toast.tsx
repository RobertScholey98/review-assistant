import { Children, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { AlertTriangle, CircleAlert, CircleCheck, Info, X, type LucideIcon } from "lucide-react"
import { cn } from "cn"

import type { Notice } from "@/notice"
import { Button } from "@/components/ui/button"

type Tone = "danger" | "success" | "info" | "warning"

const TONE: Record<Tone, { readonly icon: LucideIcon; readonly ink: string }> = {
  danger: { icon: CircleAlert, ink: "text-danger" },
  success: { icon: CircleCheck, ink: "text-success" },
  info: { icon: Info, ink: "text-info" },
  warning: { icon: AlertTriangle, ink: "text-warning" },
}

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
  const { icon: Icon, ink } = TONE[tone]
  const row = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    // An outstanding worktree warning can fill the stack. Reveal the newest
    // message without moving either document or stealing keyboard focus.
    const element = row.current
    const stack = element?.parentElement
    if (!element || !stack || stack.contains(document.activeElement)) return
    stack.scrollTop += element.getBoundingClientRect().top - stack.getBoundingClientRect().top
  }, [heading, message])
  return (
    <div
      ref={row}
      role={tone === "danger" ? "alert" : "status"}
      data-slot="toast"
      data-open=""
      data-tone={tone}
      className="flex min-w-0 items-start gap-2 border-b border-border bg-card py-1 pr-2 pl-4 text-sm"
    >
      <Icon aria-hidden className={cn("mt-1 size-4 shrink-0", ink)} />
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 py-0.5 wrap-anywhere">
        <p className={cn("font-medium", ink)} data-toast-title>{heading}</p>
        <p className="text-xs/relaxed whitespace-pre-line text-fg-muted">{message}</p>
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

// The stack can remount when the workspace changes pages. Keep placement with
// the original event, even if two different failures have identical copy.
const owners = new WeakMap<Notice, Element | null>()

function noticeDialog(notice: Notice, active: Element | null): Element | null {
  if (!owners.has(notice)) owners.set(notice, notice.review ? null : active)
  const owner = owners.get(notice)
  if (owner?.isConnected) return owner
  owners.set(notice, null)
  return null
}

/** A standing warning and a review's Undo stay under the title bar. Only a
 * notice issued inside a dialog joins its focus scope. On close, preserve an
 * unresolved failure in the workspace without moving it into another dialog. */
function ToastStack({ children, notice, current }: {
  children: ReactNode
  notice: Notice | null
  current: ReactNode
}) {
  const [workspace, setWorkspace] = useState<Element | null>(null)
  const [placement, setPlacement] = useState<{ notice: Notice | null; dialog: Element | null }>()
  useLayoutEffect(() => {
    setWorkspace(document.querySelector("[data-notice-region]"))
    const dialogs = document.querySelectorAll('[data-slot="dialog-content"]:not([data-closed])')
    const dialog = notice && noticeDialog(notice, dialogs.item(dialogs.length - 1))
    setPlacement({ notice, dialog })
    if (!dialog) return
    // Base UI portals are direct children of the document body.
    const observer = new MutationObserver(() => {
      if (dialog.isConnected) return
      observer.disconnect()
      owners.set(notice, null)
      setPlacement({ notice, dialog: null })
    })
    observer.observe(document.body, { childList: true })
    return () => observer.disconnect()
  }, [notice])

  const stack = (host: Element, rows: ReactNode) => createPortal(
    <div data-slot="toast-stack" role="region" aria-label="Review notices" tabIndex={0} className="grid max-h-[18svh] min-w-0 shrink-0 overflow-y-auto overscroll-contain focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
      {rows}
    </div>,
    host
  )
  // Never mount a new live region in the previous event's focus scope, even
  // for the commit before its layout effect runs.
  const ready = placement?.notice === notice
  const dialog = ready && placement.dialog
  const inWorkspace = ready && !dialog && current
  return <>
    {workspace && (Children.count(children) > 0 || inWorkspace) && stack(workspace, <>{children}{inWorkspace}</>)}
    {dialog && stack(dialog, current)}
  </>
}

export { Toast, ToastStack, noticeDialog }
