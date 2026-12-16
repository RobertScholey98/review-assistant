import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { AgentChoice } from "../../core/types";
import { modelLabel, modelOptions, type ModelCatalog, type ReadModels } from "./modelCatalog";

export function ModelPicker({ read, agent, choose }: {
  read: ReadModels; agent: AgentChoice; choose: (agent: AgentChoice) => void;
}) {
  const [catalog, setCatalog] = useState<ModelCatalog>();
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const load = useCallback(async (start?: boolean) => {
    const id = ++request.current;
    setChecking(!!start);
    setFailed(false);
    try {
      const result = await (start ? read(true) : read());
      if (request.current !== id) return;
      if (result.ok) setCatalog(result.data);
      else setFailed(true);
    } catch {
      if (request.current === id) setFailed(true);
    } finally {
      if (request.current === id) setChecking(false);
    }
  }, [read]);

  useEffect(() => {
    void load();
    return () => { request.current++; };
  }, [load]);

  const options = catalog && modelOptions(catalog, agent);
  return (
    <div className="grid min-w-0 gap-1">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {!!options?.models.length && (
          <select className="min-h-7 min-w-path max-w-full flex-1 rounded-md border border-border-strong bg-card px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label="Choose a listed model" data-model-list value={options.match?.id ?? ""}
            onChange={event => choose({ ...agent, model: event.target.value })}>
            <option value="" disabled>Choose a listed model</option>
            {options.models.map(model => <option key={model.id} value={model.id}>{modelLabel(model)}</option>)}
          </select>
        )}
        <Button variant="outline" size="xs" disabled={checking} onClick={() => void load(true)} data-check-models>
          {checking ? "Checking models…" : "Check available models"}
        </Button>
      </div>
      <p role="status" data-model-status className="text-xs text-fg-muted wrap-anywhere">
        {checking ? "Checking installed providers…" : failed ? (options?.models.length
          ? "Couldn’t refresh models. The previous list is still available."
          : "Couldn’t check models. You can still enter an ID.") : options?.status ?? "Reading saved models…"}
      </p>
    </div>
  );
}
