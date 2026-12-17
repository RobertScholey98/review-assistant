import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Plus, RefreshCw, Search, Star, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Hint } from "@/components/ui/tooltip";
import { Truncate } from "@/components/ui/truncate";
import { MODEL } from "../../core/bridge/models";
import type { AgentChoice } from "../../core/types";
import { ProviderIcon } from "./ProviderIcon";
import { displayModel, modelOptions, pickerRows, providerName, sameModel, type Choice, type ModelCatalog, type ReadModels, type Source } from "./modelCatalog";

export const ModelFavorites = createContext<{ favorites: readonly Choice[]; save: (value: Choice[]) => void } | null>(null);

type Props = {
  read?: ReadModels;
  scope: "plan" | "review";
  agent: AgentChoice;
  choose: (agent: AgentChoice) => void;
  disabled?: boolean;
};

export function ModelPicker({ read, agent, choose, scope, disabled }: Props) {
  const saved = useContext(ModelFavorites);
  const favorites = saved?.favorites ?? [];
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<Source>(agent.provider);
  const [query, setQuery] = useState("");
  const [custom, setCustom] = useState(false);
  const [catalog, setCatalog] = useState<ModelCatalog>();
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const load = useCallback(async (start: boolean) => {
    if (!read) return;
    const id = ++request.current;
    setChecking(start);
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
    void load(false);
    return () => { request.current++; };
  }, [load]);

  function toggle(next: boolean) {
    setOpen(next);
    if (!next) return;
    setSource(agent.provider);
    setQuery("");
    setCustom(false);
    // Opening a review only reads the saved list. The model button can start discovery, never a turn.
    if (!checking && !catalog?.providers.some(p => p.models.length)) void load(true);
  }

  const provider = source === "favorites" ? agent.provider : source;
  const entry = catalog?.providers.find(p => p.provider === provider);
  const rows = pickerRows(catalog, agent, favorites, source, query);
  const current = catalog && modelOptions(catalog, agent).match;
  const text = displayModel(agent.model, current?.id === agent.model ? current.title : undefined);
  const typed = query.trim();
  const options = catalog && modelOptions(catalog, { ...agent, provider, model: custom ? typed : "" });
  const status = checking ? "Checking installed providers…" : failed ? "Couldn’t load models. Try refreshing or enter an ID."
    : entry?.problem || catalog?.problem || custom ? options?.status : "";
  const listHint = !typed && !custom && source !== "favorites" && !status
    ? entry?.source === "saved" ? "Saved models" : entry?.complete === false ? "Partial list" : ""
    : "";
  useEffect(() => {
    const container = list.current;
    if (!open || !container) return;
    container.scrollTop = 0;
    if (!typed && !custom) {
      container.querySelector('[data-model-option][aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
    }
  }, [open, source, typed, catalog, custom]);

  function select(choice: Choice) {
    choose({ ...agent, provider: choice.provider, model: choice.model });
    setOpen(false);
  }
  function browse(next: Source) {
    setSource(next);
    setQuery("");
    setCustom(false);
    input.current?.focus();
  }
  function move(direction: number) {
    const buttons = Array.from(list.current?.querySelectorAll<HTMLButtonElement>("[data-model-option]") ?? []);
    const index = buttons.findIndex(el => el === document.activeElement);
    const next = index < 0 ? direction < 0 ? buttons.length - 1 : 0 : index + direction;
    (buttons[next] ?? input.current)?.focus();
  }
  return (
    <Popover open={open} onOpenChange={toggle}>
      <PopoverTrigger render={
        <Button variant="ghost" disabled={disabled} className="min-w-0 max-w-picker shrink"
          aria-label={"Choose model, " + providerName[agent.provider] + " " + agent.model}
          {...{ ["data-" + scope + "-writer"]: "", ["data-" + scope + "-model"]: agent.model }}>
          <ProviderIcon provider={agent.provider} />
          <Truncate>{text || "Choose model"}</Truncate>
          <ChevronDown aria-hidden />
        </Button>
      } />
      <PopoverContent size="md" align="start" side="top" initialFocus={input} aria-label="Choose model" data-model-picker
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") event.stopPropagation();
          if (!custom && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            move(event.key === "ArrowDown" ? 1 : -1);
          }
        }}>
        <div className="-m-3 flex h-popover-sm min-h-0">
          <div className="flex shrink-0 flex-col items-center gap-1 border-r border-border bg-canvas p-1.5">
            {(["favorites", "codex", "claudeAgent"] as const).map(key => {
              const label = key === "favorites" ? "Favourites" : providerName[key];
              return <Hint key={key} side="left" label={label}>
                <Button variant="ghost" size="icon" aria-label={label} aria-pressed={source === key}
                  {...{ ["data-" + scope + "-provider"]: key }} onClick={() => browse(key)}>
                  {key === "favorites" ? <Star aria-hidden /> : <ProviderIcon provider={key} />}
                </Button>
              </Hint>;
            })}
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5 focus-within:border-ring">
              <Search className="size-4 shrink-0 text-fg-muted" aria-hidden />
              <input ref={input} className="h-7 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-fg-muted" value={query} spellCheck={false} autoComplete="off" data-model-search
                aria-label={custom ? "Custom model ID" : "Search models"} placeholder={custom ? "Enter a model ID" : "Search all models…"}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={e => {
                  if (e.nativeEvent.isComposing || e.key !== "Enter") return;
                  e.preventDefault();
                  if (custom && MODEL.test(typed)) select({ provider, model: typed });
                  if (!custom && rows[0]) select(rows[0]);
                }} />
              {query && <Button variant="ghost" size="icon-xs" aria-label="Clear" onClick={() => { setQuery(""); input.current?.focus(); }}><X /></Button>}
            </div>
            <div className="flex items-center gap-1.5 px-3 pt-2 pb-1 text-xs font-medium text-fg-muted">
              {custom ? providerName[provider] + " · Custom model" : typed ? "Search results" : source === "favorites" ? "Favourites" : providerName[source]}
              <span className="ml-auto font-normal">{listHint}</span>
              {read && <Hint label="Refresh available models" side="left"><Button variant="ghost" size="icon-xs" disabled={checking}
                aria-label="Refresh available models" onClick={() => void load(true)} data-check-models>
                <RefreshCw aria-hidden className={checking ? "motion-safe:animate-spin" : ""} />
              </Button></Hint>}
            </div>
            <div ref={list} data-model-list className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-1.5">
              {custom ? <div className="grid gap-1 px-1.5 py-1">
                <Button disabled={!MODEL.test(typed)} variant="outline" onClick={() => select({ provider, model: typed })} data-model-apply>Use model ID</Button>
                {typed && !MODEL.test(typed) && <p className="text-xs text-danger">Enter a valid model ID of up to 100 characters.</p>}
              </div> : rows.length ? rows.map(row => (
                <div key={row.provider + "/" + row.model} className="group flex min-w-0 items-center gap-0.5">
                  <Button variant="ghost" size="choice" aria-pressed={row.selected} className="min-w-0 flex-1"
                    data-model-option={row.model} data-model-provider={row.provider}
                    aria-label={providerName[row.provider] + " · " + row.label + " · " + row.model} onClick={() => select(row)}>
                    {(typed || source === "favorites") && <ProviderIcon provider={row.provider} />}
                    <Truncate className="flex-1">{row.label}</Truncate>
                    {row.detail && <span className="text-xs font-normal text-fg-muted">{row.detail}</span>}
                    {row.selected && <Check aria-hidden className="text-accent" />}
                  </Button>
                  {saved && <Button variant="ghost" size="icon-xs" aria-label={(row.favorite ? "Remove from favourites, " : "Add to favourites, ") + row.label}
                    disabled={!row.favorite && favorites.length >= 100} data-model-favorite={row.model}
                    onClick={() => saved.save(row.favorite ? favorites.filter(f => !sameModel(f, row))
                      : [...favorites, { provider: row.provider, model: row.model }])}>
                    <Star aria-hidden className={row.favorite ? "fill-current text-accent" : "text-fg-muted opacity-50 group-hover:opacity-100"} />
                  </Button>}
                </div>
              )) : <p className="p-3 text-sm text-fg-muted">{typed ? "No matching models" : "Star a model to keep it here."}</p>}
            </div>
            <div className="flex shrink-0 flex-col items-start gap-1 border-t border-border px-2 py-1.5">
              {status && <p role="status" data-model-status className="max-h-16 overflow-y-auto px-1 text-xs text-fg-muted wrap-anywhere">{status}</p>}
              <Button variant="ghost" size="xs" data-model-custom onClick={() => {
                if (custom) return browse(provider);
                setCustom(true);
                input.current?.focus();
              }}>{custom ? "Back to models" : <><Plus aria-hidden />Use a custom {providerName[provider]} ID</>}</Button>
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
