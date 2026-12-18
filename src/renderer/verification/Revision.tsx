import { GitCommitHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from "@/components/ui/popover";
import { revisionName } from "./status";

/** Keep the full, selectable SHA available even when two prefixes coincide. */
export function Commit({ head, label, compared, project, branch, passed, checking }: {
  head: string; label: string; compared?: string; project?: string; branch?: string; passed?: readonly string[]; checking?: boolean;
}) {
  const different = compared && compared !== head;
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="ghost" size="xs" aria-label={label + " " + head} />}>
        <GitCommitHorizontal aria-hidden />
        {branch && !passed ? <span className="sr-only">Commit</span> : different ? "Other commit" : label}
        {passed && <span className="font-mono">{revisionName(head)}</span>}
      </PopoverTrigger>
      <PopoverContent align="end" size="md">
        <PopoverHeader heading={label} description={branch && <>{project} · <span className="font-mono">{branch}</span></>} />
        <p className="font-mono text-xs wrap-anywhere select-all">{head}</p>
        {passed && <div className="grid gap-1 border-t border-border pt-2">
          <p className="text-xs text-fg-muted">{checking && "Last check · "}Required suites passed on this commit</p>
          {passed.map(plan => <p key={plan} className="font-mono text-xs wrap-anywhere">{plan}</p>)}
        </div>}
        {different && <>
          <p className="mt-2 text-xs text-fg-muted">Reviewed commit</p>
          <p className="font-mono text-xs wrap-anywhere select-all">{compared}</p>
        </>}
      </PopoverContent>
    </Popover>
  );
}
