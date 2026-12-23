import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { ReviewId, WriterApprovals } from "../../core/types";
import type { Api } from "../api";

/** The provider stays in Ask first. Only revdoc's handling of this run's prompts changes. */
export function RunApprovals({ api, review, policy, refresh, disabled }: {
  api: Api;
  review: ReviewId;
  policy: WriterApprovals;
  refresh: () => void;
  disabled?: boolean;
}) {
  const hint = useId();
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  async function change() {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setProblem("");
    try {
      const result = await api.writerApprovals(review, {
        key: policy.key, token: policy.token, enabled: !policy.enabled,
      });
      if (!result.ok) setProblem(result.error.message);
    } catch {
      setProblem("Couldn’t confirm the change. Check the current setting before trying again.");
    } finally {
      busy.current = false;
      setSaving(false);
      refresh();
    }
  }
  return <div className="flex flex-wrap items-center gap-2 text-xs" data-run-approvals={policy.enabled ? "auto" : "ask"}>
    <p id={hint} className="min-w-0 grow basis-path text-fg-muted">
      {policy.enabled ? "Auto allows commands and file access for this run. Questions still wait for you."
        : policy.paused ? "Auto paused. Check the last response before allowing more commands."
        : "Auto allows pending and future commands and file access for this run only."}
    </p>
    <Button size="xs" variant="outline" disabled={saving || disabled} aria-describedby={hint}
      onClick={() => void change()} data-run-approval-toggle>
      {saving ? "Updating…" : policy.enabled ? "Switch to Ask first" : "Allow for this run"}
    </Button>
    {problem && <p role="alert" className="w-full text-danger">{problem}</p>}
  </div>;
}
