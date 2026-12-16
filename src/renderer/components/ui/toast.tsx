import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { AlertTriangle, CircleAlert, CircleCheck, Info, X, type LucideIcon } from "lucide-react"
import { cn } from "cn"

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
      className="flex min-w-0 items-start gap-2 border-b border-border bg-card py-1.5 pr-2 pl-4 text-sm"
    >
      <Icon aria-hidden className={cn("mt-1 size-4 shrink-0", ink)} />
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 py-0.5 wrap-anywhere">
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
 * Reserve space under the title bar, even when code fills the workspace. An open
 * dialog owns focus, so its notices must be inside that dialog's layout too.
 * Bound the stack for long failures and recovered drafts without cutting off text.
 */
function ToastStack({ children, workspaceOnly }: { children: ReactNode; workspaceOnly?: boolean }) {
  const [host, setHost] = useState<Element | null>(null)
  useLayoutEffect(() => {
    const place = () => {
      const dialogs = document.querySelectorAll('[data-slot="dialog-content"]')
      // A shortcut to undo the last reading action belongs beside the item,
      // even when a modal opens before the shortcut expires.
      const dialog = workspaceOnly ? null : dialogs[dialogs.length - 1]
      setHost(dialog ?? document.querySelector("[data-notice-region]"))
    }
    place()
    // Base UI mounts the dialog portals as direct children of the document body.
    const observer = new MutationObserver(place)
    observer.observe(document.body, { childList: true })
    return () => observer.disconnect()
  }, [workspaceOnly])
  if (!host) return null
  return createPortal(
    <div data-slot="toast-stack" role="region" aria-label="Review notices" tabIndex={0} className="grid max-h-[18svh] min-w-0 shrink-0 overflow-y-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
      {children}
    </div>,
    host
  )
}

export { Toast, ToastStack }
