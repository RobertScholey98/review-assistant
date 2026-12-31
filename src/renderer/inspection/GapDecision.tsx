import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { Gap, Treatment, TreatmentAction } from "../../core/review/treatments";
import { useUnsaved } from "../closing";

export type DirectReview = { gap: Gap; inspected: boolean; save: (action: TreatmentAction) => Promise<void> };
const labels: Record<Treatment["kind"], string> = {
  direct: "Reviewed directly",
  support: "Supporting test or call site",
  accepted: "Accept additional behaviour",
  limited: "Reviewed with limitations",
};

export function GapDecision({ review: { gap, inspected, save }, path }: { review: DirectReview; path: string }) {
  const [decision, setDecision] = useState<Treatment["kind"]>(
    gap.category === "support" ? "support" : gap.category === "unsupported" ? "limited" : "direct",
  );
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // The reason stays in the field once it is recorded, and the review that says so arrives a moment after the answer.
  const [recorded, setRecorded] = useState<string>();
  useUnsaved(!gap.treatment && reason.trim() !== "" && reason !== recorded);
  async function record() {
    setBusy(true);
    setError("");
    try {
      await save({
        kind: "treatment",
        operation: crypto.randomUUID(),
        expected: gap.expected,
        path,
        decision: gap.treatment ? "undo" : decision,
        reason: gap.treatment ? "Undo direct review" : reason,
      });
      if (!gap.treatment) setRecorded(reason);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Check the file before trying again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      data-direct-review
      className="sticky left-0 grid max-w-prose gap-2 border-b border-border p-3 text-sm whitespace-normal"
      data-no-dive
    >
      <h3 className="font-medium wrap-anywhere">
        {gap.treatment ? labels[gap.treatment.kind] : "Explanation needed"} · {path}
      </h3>
      <p className="text-fg-muted">{gap.reason}</p>
      {gap.treatment ? (
        <p className="wrap-anywhere">{gap.treatment.reason}</p>
      ) : !inspected ? (
        <p>Mark the changes inspected, then record a decision here. Item approvals stay separate.</p>
      ) : (
        <>
          <select
            className="w-full rounded border border-border bg-card p-1"
            aria-label="How this change was reviewed"
            value={decision}
            disabled={busy}
            onChange={(e) => setDecision(e.target.value as Treatment["kind"])}
          >
            {Object.entries(labels).map(([k, label]) => (
              <option value={k} key={k}>
                {label}
              </option>
            ))}
          </select>
          <textarea
            rows={2}
            maxLength={1200}
            className="w-full rounded border border-border p-2"
            aria-label="Reason for the decision"
            placeholder="What did you check? Include any remaining uncertainty."
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            disabled={busy}
          />
        </>
      )}
      {(gap.treatment || inspected) && (
        <Button variant="outline" size="xs" disabled={busy || (!gap.treatment && !reason.trim())} onClick={() => void record()}>
          {gap.treatment ? "Undo decision" : "Record decision"}
        </Button>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </section>
  );
}
