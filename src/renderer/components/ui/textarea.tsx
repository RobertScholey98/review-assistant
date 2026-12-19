import * as React from "react"
import { cn } from "cn"

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-16 w-full rounded-md text-pretty border border-border-strong bg-card px-2 py-2 text-base motion-safe:transition-colors outline-none placeholder:text-fg-muted focus-visible:border-ring [&:not(.border-0)]:focus-visible:ring-1 [&:not(.border-0)]:focus-visible:ring-ring disabled:cursor-not-allowed disabled:bg-border-strong/50 disabled:opacity-50 aria-invalid:border-danger aria-invalid:ring-2 aria-invalid:ring-danger/20 md:text-sm dark:disabled:bg-border-strong/80 dark:aria-invalid:border-danger/50 dark:aria-invalid:ring-danger/40",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
