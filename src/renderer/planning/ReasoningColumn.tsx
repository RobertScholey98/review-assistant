import { useCallback } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { supportsEffort, type EffortOption } from "../../core/bridge/models";
import { showSelection } from "./showSelection";
import { effortLabel, providerName, type Choice } from "./modelCatalog";

/** The column always describes the selected model, even when browsing another provider. */
export function ReasoningColumn({ model, writer, provider, unlisted, value, levels, choose, back, checking, defaultLabel = "Default" }: {
  defaultLabel?: string;
  writer: boolean;
  provider?: Choice["provider"];
  unlisted?: boolean;
  model: string;
  value?: string;
  levels?: readonly EffortOption[];
  choose: (id: string) => void;
  back: () => void;
  checking: boolean;
}) {
  const hasValue = levels?.some(l => l.id === value);
  const positionLevels = useCallback((group: HTMLDivElement | null) => {
    if (!group) return;
    const selected = group.querySelector('[aria-checked="true"]');
    if (selected) return showSelection(group, selected);
    group.scrollTop = 0;
  }, [levels, value]);
  return (
    <div className="flex min-h-0 w-2/5 max-w-picker min-w-0 shrink-0 flex-col border-l border-border bg-canvas" data-model-picker-effort>
      <div className="mx-2 flex min-h-10 shrink-0 items-center border-b border-border px-1 text-sm font-medium">
        Reasoning
      </div>
      <div className="flex min-h-0 flex-1 flex-col p-1.5" key={provider + "/" + model}>
        <div className="grid min-w-0 shrink-0 gap-0.5 px-2 py-1 text-xs">
          <span className="text-fg-muted">{writer ? "Current writer" : "Current model"}</span>
          <span className="max-h-16 overflow-y-auto text-sm font-medium wrap-anywhere">{provider ? providerName[provider] + " · " + model : model}</span>
          {unlisted && <span className="text-warning">Unlisted model</span>}
        </div>
        {!value || !levels?.length ? (
          <div className="grid min-h-0 gap-1.5 overflow-y-auto overscroll-contain p-2 text-xs text-fg-muted wrap-anywhere" role="status">
            {value && !levels && <span>Saved effort · {effortLabel(value)}</span>}
            <p>{!value ? "Choose a model to set a different reasoning level."
              : checking ? "Checking reasoning levels…"
              : levels && !supportsEffort(levels, value) ? "Saved " + effortLabel(value) + " is unavailable. Select this model again to use its default."
              : levels ? "This model has no adjustable reasoning levels."
              : "No levels reported. Refresh to check availability."}</p>
          </div>
        ) : (
          <div ref={positionLevels} role="radiogroup" aria-label={"Reasoning for " + (provider ? providerName[provider] + " " : "") + model} className="grid min-h-0 auto-rows-max gap-0.5 overflow-y-auto overscroll-contain"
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
            {!hasValue && <p className="px-2 py-1 text-xs text-warning wrap-anywhere" role="status">{effortLabel(value)} is unavailable. Choose a level.</p>}
            {levels.map((level, i) => (
              <Button key={level.id} variant="ghost" size="choice" role="radio" aria-checked={value === level.id}
                tabIndex={(hasValue ? value === level.id : i === 0) ? 0 : -1}
                data-effort-level={level.id} onClick={() => choose(level.id)}>
                <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-1.5 font-normal wrap-anywhere">
                  <span>{effortLabel(level.id, level.label)}</span>
                  {level.isDefault && level.label.toLowerCase() !== "default" && <span className="text-xs text-fg-muted">{defaultLabel}</span>}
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
