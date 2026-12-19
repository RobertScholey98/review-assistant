import { useLayoutEffect, useRef, type ReactNode } from "react"
import { Tabs as TabsPrimitive } from "@base-ui/react/tabs"
import { X } from "lucide-react"
import { cn } from "cn"

type Tab<T extends string> = {
  readonly value: T
  readonly label: ReactNode
  readonly name?: string
  /** The close button's name, such as `Close src/app.ts`. Needed when the row has `onClose`. */
  readonly closeLabel?: string
}

/**
 * A row of tabs over one view, such as the slots of a brainstorm on the stage, in a 40 px bar. Each tab is a 28 px
 * control centred in the bar, its focus ring drawn inside it so the ring stands 4 px clear of the accent underline,
 * the selection, which sits on the bar's rule below it. Arrow keys move along the row and choose as they go; Home and End jump to the
 * ends. `itemData` names a data attribute each tab carries its value in, for tests and the capture.
 *
 * With `onClose` each tab has a close button, which the arrow keys pass over: Delete closes the focused tab, and so does
 * a middle click. A row too long for its bar scrolls sideways and keeps the chosen tab in view.
 */
function Tabs<T extends string>({
  value,
  onValueChange,
  onClose,
  tabs,
  itemData,
  "aria-label": label,
}: {
  value: T | null
  onValueChange: (value: T) => void
  onClose?: (value: T) => void
  tabs: readonly Tab<T>[]
  itemData?: string
  "aria-label": string
}) {
  const list = useRef<HTMLDivElement>(null)
  const returnFocus = useRef(false)
  const closable = onClose !== undefined
  useLayoutEffect(() => {
    const viewport = list.current
    const selected = viewport?.querySelector<HTMLElement>('[role=tab][aria-selected="true"]')
    const active = selected?.closest("[data-slot=tab]")
    if (!viewport || !selected || !active) return
    if (returnFocus.current) {
      returnFocus.current = false
      selected.focus({ preventScroll: true })
    }
    // Fit an integral number of equal slots when scrolling. Both edges then
    // land in a gap, including after a resize or a keyboard selection.
    const reveal = () => {
      const bounds = viewport.getBoundingClientRect()
      if (closable) {
        const style = getComputedStyle(viewport)
        const gap = parseFloat(style.columnGap)
        // Allow nine em for the filename plus the actual space reserved
        // around it (including the close target), even at larger text sizes.
        const tabStyle = getComputedStyle(selected)
        const width = parseFloat(tabStyle.fontSize) * 9 + parseFloat(tabStyle.paddingLeft) + parseFloat(tabStyle.paddingRight)
        const slots = Math.max(1, Math.floor((bounds.width + gap) / (width + gap)))
        viewport.toggleAttribute("data-paged", slots < tabs.length)
        viewport.style.setProperty("--tab-slots", String(slots))
      }
      const tab = active.getBoundingClientRect()
      if (tab.left < bounds.left) viewport.scrollLeft -= Math.ceil(bounds.left - tab.left)
      else if (tab.right > bounds.right) viewport.scrollLeft += Math.ceil(tab.right - bounds.right)
    }
    reveal()
    const resize = new ResizeObserver(reveal)
    resize.observe(viewport)
    resize.observe(active)
    if (!closable) return () => resize.disconnect()
    // Also suppress partial close targets during a trackpad gesture.
    const clipped = new IntersectionObserver(entries => {
      for (const entry of entries) entry.target.toggleAttribute("data-clipped", entry.intersectionRatio < 0.99)
    }, { root: viewport, threshold: 0.99 })
    viewport.querySelectorAll("[data-slot=tab]").forEach(tab => clipped.observe(tab))
    return () => {
      resize.disconnect()
      clipped.disconnect()
    }
  }, [value, tabs.length, closable])
  return (
    <TabsPrimitive.Root data-slot="tabs" value={value} onValueChange={(next) => onValueChange(next as T)} className="flex min-w-0 self-stretch">
      <TabsPrimitive.List ref={list} aria-label={label} activateOnFocus className="flex min-w-0 items-center gap-1 self-stretch overflow-x-auto [scrollbar-width:none]">
        {tabs.map((t) => (
          <span key={t.value} className="relative flex max-w-picker min-w-0 shrink-0 items-center" data-slot="tab">
            <TabsPrimitive.Tab
              value={t.value}
              aria-label={t.name}
              {...(itemData === undefined ? {} : { [`data-${itemData}`]: t.value })}
              onKeyDown={onClose === undefined ? undefined : (e) => {
                if (e.key !== "Delete" || e.repeat || e.nativeEvent.isComposing) return
                e.preventDefault()
                returnFocus.current = true
                onClose(t.value)
              }}
              onAuxClick={onClose === undefined ? undefined : (e) => e.button === 1 && onClose(t.value)}
              className={cn(
                "relative flex h-7 min-w-0 items-center rounded-md px-2 text-sm text-fg-muted outline-none select-none after:absolute after:inset-x-2 after:-bottom-1.5 after:h-0.5 after:rounded-full hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-active:font-medium data-active:text-fg data-active:after:bg-accent",
                onClose !== undefined && "pr-8",
              )}
            >
              <span className="truncate">{t.label}</span>
            </TabsPrimitive.Tab>
            {onClose !== undefined && (
              <button
                type="button"
                tabIndex={-1}
                aria-label={t.closeLabel ?? "Close"}
                onClick={() => onClose(t.value)}
                className="absolute right-1 grid size-6 place-items-center rounded-sm text-fg-muted hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                data-tab-close
              >
                <X aria-hidden className="size-3.5" />
              </button>
            )}
          </span>
        ))}
      </TabsPrimitive.List>
    </TabsPrimitive.Root>
  )
}

export { Tabs }
