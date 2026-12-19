import { Square, SquareCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { type EffortOption, type WriterModel, writerKey } from "../../core/bridge/models";
import { arrowFocus } from "../arrowFocus";
import { displayModel, effortLabel, providerName, sameModel, type Choice } from "./modelCatalog";

export function writerSummary(choices: readonly WriterModel[]) {
  if (!choices.length) return "Review writer only";
  const models = new Set(choices.map(c => JSON.stringify([c.provider, c.model]))).size;
  const first = choices[0]!;
  if (models === 1) return displayModel(first.model) + " · " +
    (choices.length === 1 ? effortLabel(first.effort) : choices.length + " levels");
  return models + " models · " + choices.length + " choices";
}

export function AllowedLevels({ model, label, levels, draft, change, back, checking }: {
  model: Choice | null;
  label: string;
  levels?: readonly EffortOption[];
  draft: readonly WriterModel[];
  change: (draft: WriterModel[]) => void;
  back: () => void;
  checking: boolean;
}) {
  const selected = draft.filter(row => model && sameModel(row, model));
  const options = levels?.length === 0 ? [{ id: "default", label: "Provider default", isDefault: false }] : levels ?? [];
  // Keep retired choices visible for removal. Never infer capabilities from a different model.
  const missing = selected.filter(row => !options.some(level => level.id === row.effort));
  const name = model ? providerName[model.provider] + " · " + label : "Choose a model";
  return (
    <div className="flex min-h-0 w-2/5 max-w-picker min-w-0 shrink-0 flex-col border-l border-border bg-canvas" data-model-picker-effort>
      <div className="mx-2 flex min-h-10 shrink-0 items-center border-b border-border px-1 text-sm font-medium">
        Allowed reasoning
      </div>
      <div className="flex min-h-0 flex-col p-1.5">
        <span className="max-h-16 shrink-0 overflow-y-auto px-2 py-1 text-sm font-medium wrap-anywhere">{name}</span>
        {model && <div key={name} role="group" aria-label={"Allowed reasoning for " + name}
          className="grid min-h-0 auto-rows-max gap-0.5 overflow-y-auto overscroll-contain"
          onKeyDown={e => {
            if (e.altKey || e.metaKey || e.ctrlKey) return;
            if (e.key === "ArrowLeft") { e.preventDefault(); back(); }
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.stopPropagation();
              arrowFocus(e, "[data-effort-level]:enabled");
            }
          }}>
          {!levels && <p role="status" className="px-2 py-1 text-xs text-fg-muted">
            {checking ? "Checking reasoning levels…" : "No levels reported. Refresh to check availability."}
          </p>}
          {[...options, ...missing.map(row => ({ id: row.effort, label: effortLabel(row.effort), isDefault: false }))].map(level => {
            const checked = selected.some(row => row.effort === level.id);
            const choice = { provider: model.provider, model: model.model, effort: level.id };
            return (
              <Button key={level.id} variant="ghost" size="choice" role="checkbox" aria-checked={checked}
                data-effort-level={level.id} disabled={!checked && draft.length >= 100}
                onClick={() => change(checked ? draft.filter(row => writerKey(row) !== writerKey(choice)) : [...draft, choice])}>
                {checked ? <SquareCheck aria-hidden className="text-accent" /> : <Square aria-hidden className="text-fg-muted" />}
                <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-1.5 font-normal wrap-anywhere">
                  {effortLabel(level.id, level.label)}
                  {!levels ? <span className="text-xs text-fg-muted">Saved</span>
                    : missing.some(row => row.effort === level.id) ? <span className="text-xs text-warning">Unavailable</span>
                    : level.isDefault && <span className="text-xs text-fg-muted">Default</span>}
                </span>
              </Button>
            );
          })}
          {draft.length >= 100 && <p role="status" className="px-2 py-1 text-xs text-fg-muted">100 choices allowed.</p>}
        </div>}
      </div>
    </div>
  );
}
