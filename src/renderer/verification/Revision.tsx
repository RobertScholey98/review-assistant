import { GitCommitHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from "@/components/ui/popover";

/** Keep the full, selectable SHA available even when two prefixes coincide. */
export function Commit({ head, label, compared }: { head: string; label: string; compared?: string }) {
  const ambiguous = compared && compared !== head && compared.slice(0, 8) === head.slice(0, 8);
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="ghost" size="xs" aria-label={label + " " + head} />}>
        <GitCommitHorizontal aria-hidden />
        {ambiguous ? "Other commit" : <span className="font-mono">{head.slice(0, 8)}</span>}
      </PopoverTrigger>
      <PopoverContent align="end" size="md">
        <PopoverHeader heading={label} />
        <span className="font-mono text-xs wrap-anywhere select-all">{head}</span>
      </PopoverContent>
    </Popover>
  );
}
