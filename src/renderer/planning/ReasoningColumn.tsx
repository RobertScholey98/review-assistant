import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Truncate } from "@/components/ui/truncate";
import { supportsEffort, type EffortOption } from "../../core/bridge/models";
import { effortLabel } from "./modelCatalog";

/** The column always describes the selected model, even when browsing another provider. */
export function ReasoningColumn({ model, value, levels, choose, back, checking }: {
  model: string;
  value?: string;
  levels?: readonly EffortOption[];
  choose: (id: string) => void;
  back: () => void;
  checking: boolean;
}) {
  const hasValue = levels?.some(l => l.id === value);
  return (
    <div className="flex min-h-0 w-2/5 max-w-picker min-w-0 shrink-0 flex-col border-l border-border bg-canvas" data-model-picker-effort>
      <div className="mx-2 flex min-h-10 shrink-0 items-center gap-2 border-b border-border px-1 text-xs text-fg-muted">
        <span className="font-medium">Reasoning</span>
        {value && <Truncate className="ml-auto">{model}</Truncate>}
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain p-1.5" key={model}>
        {!value || !levels?.length ? (
          <p className="p-2 text-xs text-fg-muted" role="status">
            {!value ? "Follow review uses low effort. Choose a model to set its reasoning level."
              : checking ? "Checking reasoning levels…"
              : levels && !supportsEffort(levels, value) ? "This model no longer offers reasoning levels. Select it again to use its default."
              : levels ? "This model has no adjustable reasoning levels."
              : "No levels reported. Refresh models to check availability."}
          </p>
        ) : (
          <div role="radiogroup" aria-label={"Reasoning for " + model} className="grid gap-0.5"
            onKeyDown={e => {
              if (e.altKey || e.metaKey || e.ctrlKey) return;
              if (e.key === "ArrowLeft") { e.preventDefault(); back(); return; }
              if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
              e.preventDefault();
              e.stopPropagation();
              const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("[data-effort-level]"));
              const index = buttons.indexOf(e.target as HTMLButtonElement);
              const next = e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1 :
                (index + (e.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length;
              buttons[next]?.focus();
            }}>
            {!hasValue && <p className="p-2 text-xs text-warning" role="status">{effortLabel(value)} is unavailable. Choose a level.</p>}
            {levels.map((level, i) => (
              <Button key={level.id} variant="ghost" size="choice" role="radio" aria-checked={value === level.id}
                tabIndex={(hasValue ? value === level.id : i === 0) ? 0 : -1}
                data-effort-level={level.id} onClick={() => choose(level.id)}>
                <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-1.5 font-normal wrap-anywhere">
                  <span>{level.label}</span>
                  {level.isDefault && level.label.toLowerCase() !== "default" && <span className="text-xs text-fg-muted">Default</span>}
                </span>
                <Check aria-hidden className={value === level.id ? "text-accent" : "invisible"} />
              </Button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
