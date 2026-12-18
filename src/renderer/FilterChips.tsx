import { Button } from "@/components/ui/button";
import { Count } from "@/components/ui/count";

/**
 * A row of chips, one pressed: the filters, shown whole so each count is in sight without opening anything. A chip
 * with nothing behind it is left out unless it is the one pressed, or `keep` names it.
 */
export function FilterChips<T extends string>({
  label,
  quiet,
  labels,
  counts,
  keep,
  value,
  onChange,
}: {
  label: string;
  quiet?: boolean;
  labels: Record<T, string>;
  /** A filter with no count shows none. */
  counts: Partial<Record<T, number>>;
  keep: readonly T[];
  value: T;
  onChange: (value: T) => void;
}) {
  const shown = (Object.keys(labels) as T[]).filter((f) => f === value || keep.includes(f) || (counts[f] ?? 1) > 0);
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1" data-filter-chips>
      {shown.map((f) => (
        <Button key={f} size="xs" variant={quiet ? "ghost" : "outline"} aria-pressed={f === value} onClick={() => onChange(f)} data-filter-chip={f}>
          {labels[f]}
          {counts[f] !== undefined && <Count>{counts[f]}</Count>}
        </Button>
      ))}
    </div>
  );
}
