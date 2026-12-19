import type { FileChange } from "../../core/types";
import type { InspectionDiff } from "./model";

/** Git ids refer to the file objects, independently of the two commits being compared. */
export function FileDetails({ path, change, objects, metadata }: Pick<InspectionDiff, "path" | "objects"> & {
  change?: FileChange | null;
  metadata: readonly string[];
}) {
  const binary = change?.binary;
  const paths = objects || change?.from || binary || change?.status === "deleted";
  if (!paths && !metadata.length) return null;
  return (
    <div className="sticky left-0 grid gap-1.5 border-b border-border bg-card px-3 py-2 text-xs wrap-anywhere" data-file-metadata data-no-dive>
      {paths && (["before", "after"] as const).map(side => {
        const before = side === "before";
        const object = objects?.[side];
        const missing = change?.status === (before ? "added" : "deleted");
        return (
          <div key={side} className="flex min-w-0 gap-2" data-file-object={side}>
            <span className="w-12 shrink-0 font-medium text-fg-muted">{before ? "Before" : "After"}</span>
            {missing ? <span className="text-fg-muted">{before ? "New file" : "Deleted"}</span> :
              <div className="grid min-w-0 gap-0.5">
                <bdi className="font-mono">{before ? change?.from ?? path : path}</bdi>
                {binary && !object && <span className="text-fg-muted">Object details unavailable</span>}
                {object && <>
                  <span>{object.bytes === null ? "Size unavailable" : object.bytes.toLocaleString("en-GB") + (object.bytes === 1 ? " byte" : " bytes")} · Mode <span className="font-mono">{object.mode}</span></span>
                  <span className="text-fg-muted">Git object <span className="font-mono">{object.oid}</span></span>
                </>}
              </div>}
          </div>
        );
      })}
      {metadata.map(label => label === "Renamed from " + change?.from ? null : <p key={label}>{label}</p>)}
    </div>
  );
}
