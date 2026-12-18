import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

/** The compact label names the versions. Keep exact, selectable IDs close to
 * the comparison without resizing the code viewport to inspect them. */
export function CommitDetails({ label, entries }: {
  label: string;
  entries: readonly (readonly [role: string, sha: string | undefined])[];
}) {
  const commits = entries.filter((entry): entry is readonly [string, string] => !!entry[1]);
  if (!commits.length) return <span>{label}</span>;
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="ghost" size="xs" />}>
        {label}<ChevronDown aria-hidden />
        <span className="sr-only">{commits.map(([role, sha]) => ` · ${role} ${sha.slice(0, 8)}`).join("")}</span>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label="Commit details">
        {commits.map(([role, sha]) => (
          <div className="grid gap-1" key={role}>
            <span className="font-medium">{role}</span>
            <bdi className="font-mono text-xs wrap-anywhere select-all">{sha}</bdi>
          </div>
        ))}
      </PopoverContent>
    </Popover>
  );
}
