import * as React from "react"
import { Popover as PopoverPrimitive } from "@base-ui/react/popover"
import { cn } from "cn"

import { overlaySurface } from "@/components/ui/overlay"
import { HintAnchor } from "@/components/ui/tooltip"
import { useOwnerWindow, usePopupContainer } from "@/hooks/use-owner-window"

function Popover({ ...props }: PopoverPrimitive.Root.Props) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />
}

function PopoverTrigger({ ...props }: PopoverPrimitive.Trigger.Props) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

const WIDTH = { sm: "w-popover-sm", md: "w-popover-md", lg: "w-popover-lg", picker: "w-dialog" } as const

/** Only mounted while open. Keep a long workspace menu above the decision
 * bar, including when a reminder adds a row. A dialog has its own workspace. */
function MenuPositioner(props: PopoverPrimitive.Positioner.Props) {
  const [bottom, setBottom] = React.useState(8)
  const { document, view } = useOwnerWindow()
  React.useLayoutEffect(() => {
    const bar = document.querySelector("[data-verdict-bar]")
    if (!bar || document.querySelector('[data-slot="dialog-content"][data-open]')) return
    const measure = () => setBottom(Math.max(8, view.innerHeight - bar.getBoundingClientRect().top + 8))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(bar)
    return () => observer.disconnect()
  }, [document, view])
  return <PopoverPrimitive.Positioner collisionPadding={{ top: 8, right: 8, bottom, left: 8 }} {...props} />
}

/** Popovers share 12 px padding and a 12 px gap between parts. */
function PopoverContent({
  size = "sm",
  align = "center",
  alignOffset = 0,
  side = "bottom",
  sideOffset = 6,
  ...props
}: Omit<PopoverPrimitive.Popup.Props, "className"> & { size?: keyof typeof WIDTH } &
  Pick<
    PopoverPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset"
  >) {
  const container = usePopupContainer()
  return (
    <PopoverPrimitive.Portal container={container}>
      {/* A hint inside a popover opens off its own control, even when the popover's trigger sits in a hint row. */}
      <HintAnchor.Provider value={null}>
        <MenuPositioner
          align={align}
          alignOffset={alignOffset}
          side={side}
          sideOffset={sideOffset}
          className="isolate z-popover"
        >
          <PopoverPrimitive.Popup
            data-slot="popover-content"
            className={cn(overlaySurface(), "flex max-h-(--available-height) max-w-(--available-width) flex-col gap-3 overflow-y-auto overscroll-contain scroll-py-2 p-3 text-sm", WIDTH[size])}
            {...props}
          />
        </MenuPositioner>
      </HintAnchor.Provider>
    </PopoverPrimitive.Portal>
  )
}

const TITLE = "text-base font-semibold tracking-tight wrap-anywhere"
const DESCRIPTION = "text-sm text-fg-muted wrap-anywhere"

/**
 * A popover's title over its description. An `icon`, such as a state's spinner or check, hangs before the title as
 * the Callout's does, so the description starts under the title's words and the header keeps one left edge.
 */
function PopoverHeader({ heading, description, icon }: { heading: React.ReactNode; description?: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <div data-slot="popover-header" className={cn("grid min-w-0 shrink-0 gap-0.5", icon !== undefined && "grid-cols-[auto_minmax(0,1fr)] items-center gap-x-1.5")}>
      {icon}
      <PopoverPrimitive.Title data-slot="popover-title" className={TITLE}>
        {heading}
      </PopoverPrimitive.Title>
      {description !== undefined && (
        <PopoverPrimitive.Description data-slot="popover-description" className={cn(DESCRIPTION, icon !== undefined && "col-start-2")}>
          {description}
        </PopoverPrimitive.Description>
      )}
    </div>
  )
}

/**
 * A popover placed by its caller rather than a Popover's positioner, such as the pin composer at the element the user
 * picked: the same surface, widths, padding and gap. It is a flex column like PopoverContent, so a long row truncates
 * inside it; a grid's track would widen to the row and run its controls past the box's edge.
 *
 * Its place comes from the caller's inline style, which may be set a render after it mounts, once it has been
 * measured. Nothing transitions, so it is at that place at once: the surface's duration would otherwise slide it
 * there, and keep it hidden for the instant in which its caller gives it the focus. A caller that scrolls it into view
 * gets 8 px of the page around it.
 */
function OverlayPanel({ size = "sm", ...props }: Omit<React.ComponentProps<"div">, "className"> & { size?: keyof typeof WIDTH }) {
  return <div data-slot="overlay-panel" className={cn(overlaySurface(), "absolute z-popover flex scroll-my-2 flex-col gap-3 p-3 text-sm transition-none", WIDTH[size])} {...props} />
}

/** The popover header on an overlay that isn't a Popover, such as the pin composer, which it titles by `id`. */
function OverlayHeader({ id, heading, description }: { id: string; heading: React.ReactNode; description: React.ReactNode }) {
  return (
    <div data-slot="popover-header" className="grid min-w-0 gap-0.5">
      <h2 id={id} className={TITLE}>
        {heading}
      </h2>
      <p data-slot="popover-description" className={cn(DESCRIPTION, "truncate")}>
        {description}
      </p>
    </div>
  )
}

/**
 * A hint on the left, then the actions: the dismiss before the primary. The hint stands 16 px off them, well over the
 * 6 px inside the group, so its last words never read as one phrase with the Ctrl+Enter key. `lead` is a quieter
 * action that stands at the far left, apart from the group: a ghost button, whose own 8 px of padding and an 8 px gap
 * put its words 16 px off the group too. A footer with a lead puts the group under it where the two don't fit on one
 * row, so no action is pushed out of the footer.
 */
function PopoverFooter({ hint, lead, children }: { hint?: React.ReactNode; lead?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div data-slot="popover-footer" className={cn("-mx-3 -mb-3 flex shrink-0 items-center border-t border-fg/10 bg-canvas/60 px-3 py-2", lead === undefined ? "gap-4" : "flex-wrap gap-2")}>
      {lead}
      {hint !== undefined && <span className="min-w-0 truncate text-xs text-fg-muted">{hint}</span>}
      <span className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5">{children}</span>
    </div>
  )
}

export {
  OverlayHeader,
  OverlayPanel,
  Popover,
  PopoverContent,
  PopoverFooter,
  PopoverHeader,
  PopoverTrigger,
}
