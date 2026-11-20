import { ScanSearch } from "lucide-react";

/** The brand mark: a lens over lines, in the accent. */
export function Mark({ size }: { size: 16 | 20 }) {
  return <ScanSearch size={size} className="text-accent" aria-hidden data-mark />;
}
