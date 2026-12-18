import { GitCommitHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from "@/components/ui/popover";

/** Keep the full, selectable SHA available even when two prefixes coincide. */
export function Commit({ head, label, compared }: { head: string; label: string; compared?: string }) {
  const different = compared && compared !== head;
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="ghost" size="xs" aria-label={label + " " + head} />}>
        <GitCommitHorizontal aria-hidden />
        {label === "Reviewed commit" ? "Commit" : different ? "Other commit" : label}
      </PopoverTrigger>
      <PopoverContent align="end" size="md">
        <PopoverHeader heading={label} />
        <p className="font-mono text-xs wrap-anywhere select-all">{head}</p>
        {different && <>
          <p className="mt-2 text-xs text-fg-muted">Reviewed commit</p>
          <p className="font-mono text-xs wrap-anywhere select-all">{compared}</p>
        </>}
      </PopoverContent>
    </Popover>
  );
}
