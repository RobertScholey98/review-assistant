import { cva } from "class-variance-authority"

/**
 * The one surface every floating thing is drawn on: popovers, menus, the select list, tooltips, dialogs and the pin
 * composer. Only the tone differs, so a tooltip reads as a label and the rest read as panels. `npm run lint:design`
 * fails a raised fill or a floating shadow anywhere else.
 */
export const overlaySurface = cva(
  "overlay-surface origin-(--transform-origin) rounded-lg outline-hidden",
  {
    variants: {
      tone: {
        // A modal has the reading surface of the card. Its own menus rise one level above it.
        dialog: "rounded-xl bg-card text-fg shadow-lg ring-1 ring-fg/10",
        raised: "bg-raised text-fg shadow-md ring-1 ring-fg/10",
        // In dark an inverse fill is a near-white slab, so a tooltip there takes the raised panel instead.
        inverse: "bg-inverse text-inverse-fg shadow-md dark:bg-raised dark:text-fg dark:ring-1 dark:ring-fg/10",
      },
    },
    defaultVariants: { tone: "raised" },
  }
)
