import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, Check, ChevronDown, Plus, RefreshCw, Search, Star, TriangleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Truncate } from "@/components/ui/truncate";
import { MODEL } from "../../core/bridge/models";
import type { AgentChoice } from "../../core/types";
import { ProviderIcon } from "./ProviderIcon";
import { displayModel, modelOptions, pickerRows, providerName, refreshedCatalog, sameModel, type Choice, type ModelCatalog, type ReadModels, type Source } from "./modelCatalog";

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
  const trigger = useRef<HTMLButtonElement>(null);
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
      if (result.ok) setCatalog(previous => refreshedCatalog(previous, result.data));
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

  useLayoutEffect(() => {
    if (custom) input.current?.select();
  }, [custom]);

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
  const selection = catalog && modelOptions(catalog, agent);
  const current = selection?.match;
  const text = displayModel(agent.model, current?.id === agent.model ? current.title : undefined);
  const typed = query.trim();
  const options = catalog && modelOptions(catalog, { ...agent, provider, model: custom ? typed : "" });
  const problem = failed ? "Couldn’t refresh models." : options?.problem;
  const status = checking ? "Checking installed providers…" : problem;
  const listHint = typed && !custom ? "All providers" : source === "favorites" ? "Favourites"
    : entry?.source === "none" || !entry ? "Presets" : !entry.complete ? "Partial list"
    : entry.source === "saved" ? "Saved models" : "Live models";
  const warning = selection?.unlisted;
  const correction = selection?.suggestion;
  const suggestion = custom ? options?.suggestion : undefined;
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
    const index = buttons.findIndex(el => el.parentElement?.contains(document.activeElement));
    const next = index < 0 ? direction < 0 ? buttons.length - 1 : 0 : index + direction;
    (buttons[next] ?? input.current)?.focus();
  }
  function favorite(row: typeof rows[number]) {
    if (!saved) return;
    // Removing the focused star from Favourites also removes its entire row.
    if (source === "favorites" && !typed && row.favorite) input.current?.focus();
    saved.save(row.favorite ? favorites.filter(f => !sameModel(f, row))
      : [...favorites, { provider: row.provider, model: row.model }]);
  }

  return (
    <Popover open={open} onOpenChange={toggle}>
      <PopoverTrigger render={
        <Button ref={trigger} variant="ghost" disabled={disabled} className="min-w-0 max-w-picker shrink"
          aria-label={"Choose model, " + providerName[agent.provider] + " " + agent.model + (warning ? ", unlisted" : "")}
          {...{ ["data-" + scope + "-writer"]: "", ["data-" + scope + "-model"]: agent.model }}>
          <ProviderIcon provider={agent.provider} />
          <Truncate>{text || "Choose model"}</Truncate>
          {warning && <TriangleAlert aria-hidden className="text-warning" />}
          <ChevronDown aria-hidden />
        </Button>
      } />
      {warning && (
        <div className="order-last flex min-w-0 basis-full items-center gap-2 px-2 text-xs" data-model-unlisted>
          <span className="text-warning" role="status">Model isn’t listed by {providerName[agent.provider]}.</span>
          {correction && <Button size="xs" disabled={disabled} className="min-w-0 shrink" onClick={() => {
            select({ provider: agent.provider, model: correction.id });
            trigger.current?.focus();
          }}>
            <Truncate>{"Use " + displayModel(correction.id, correction.title)}</Truncate>
          </Button>}
        </div>
      )}
      <PopoverContent size={scope === "plan" ? "lg" : "md"} align="start" alignOffset={scope === "plan" ? -14 : 0} side="top" initialFocus={input} aria-label="Choose model" data-model-picker
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") event.stopPropagation();
          if (custom || event.altKey || event.ctrlKey || event.metaKey) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            move(event.key === "ArrowDown" ? 1 : -1);
          }
          const el = event.target as HTMLElement;
          if (event.key === "ArrowRight" && el.hasAttribute("data-model-option")) {
            event.preventDefault();
            el.parentElement?.querySelector<HTMLButtonElement>("[data-model-favorite]")?.focus();
          }
          if (event.key === "ArrowLeft" && el.hasAttribute("data-model-favorite")) {
            event.preventDefault();
            el.parentElement?.querySelector<HTMLButtonElement>("[data-model-option]")?.focus();
          }
        }}>
        <div className="-m-3 flex min-h-0 flex-col">
          <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5 focus-within:border-ring">
            <Search className="size-4 shrink-0 text-fg-muted" aria-hidden />
            <input ref={input} className="h-7 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-fg-muted" value={query} spellCheck={false} autoComplete="off" data-model-search
              aria-label={custom ? "Custom model ID" : "Search models"} placeholder={custom ? "Enter a " + providerName[provider] + " model ID" : "Search all models…"}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing || e.key !== "Enter") return;
                e.preventDefault();
                if (custom && MODEL.test(typed)) select({ provider, model: typed });
                if (!custom && rows[0]) select(rows[0]);
              }} />
            {query && <Button variant="ghost" size="icon-xs" aria-label="Clear" onClick={() => { setQuery(""); input.current?.focus(); }}><X /></Button>}
          </div>
          <div role="group" aria-label="Browse models" className="flex shrink-0 items-center gap-1 px-1.5 pt-1.5">
            {(["codex", "claudeAgent", "favorites"] as const).map(key => (
              <Button key={key} variant="ghost" size="xs" className="flex-1" aria-pressed={source === key && (custom || !typed)}
                {...{ ["data-" + scope + "-provider"]: key }} onClick={() => browse(key)}>
                {key === "favorites" ? <><Star aria-hidden />Favourites</> : <><ProviderIcon provider={key} />{providerName[key]}</>}
              </Button>
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-1.5 px-3 pt-1 text-xs text-fg-muted">
            {status ? (
              <span role="status" data-model-status={custom ? undefined : ""} className={checking ? "" : "flex min-w-0 items-center gap-1.5 font-medium text-warning"}>
                {!checking && <TriangleAlert aria-hidden className="size-3.5 shrink-0" />}
                <span className="max-h-16 overflow-y-auto wrap-anywhere">{status}</span>
              </span>
            ) : custom ? providerName[provider] + " · Custom model" : listHint}
            {read && <Button variant={problem && !checking ? "outline" : "ghost"} size="xs" className="ml-auto" aria-disabled={checking}
              aria-label={problem && !checking ? "Retry model refresh" : "Refresh available models"} onClick={() => { if (!checking) void load(true); }} data-check-models>
              <RefreshCw aria-hidden className={checking ? "motion-safe:animate-spin" : ""} />{problem && !checking ? "Retry" : "Refresh"}
            </Button>}
          </div>
          <div ref={list} data-model-list className="max-h-inspector min-h-0 overflow-y-auto overscroll-contain p-1.5">
            {custom && <p role="status" data-model-status className="px-1.5 pb-2 text-xs text-fg-muted wrap-anywhere">
              {typed && !MODEL.test(typed) ? "Enter a valid model ID of up to 100 characters." : options?.status || "Use the exact ID from your provider."}
            </p>}
            {suggestion && <div className="mb-1 flex min-w-0 items-center justify-between gap-2 rounded-md bg-warning-subtle p-1.5 text-xs" data-tint>
              <span className="shrink-0 font-medium text-warning">Suggested model</span>
              <Button size="xs" className="min-w-0 shrink" onClick={() => select({ provider, model: suggestion.id })} data-model-suggestion>
                <Truncate>{"Use " + displayModel(suggestion.id, suggestion.title)}</Truncate>
              </Button>
            </div>}
            {custom ? (
              <Button className="w-full" disabled={!MODEL.test(typed)} onClick={() => select({ provider, model: typed })} data-model-apply>Use model ID</Button>
            ) : rows.length ? rows.map(row => (
              <div key={row.provider + "/" + row.model} className="group flex min-w-0 items-center gap-1 rounded-md hover:bg-hover">
                <Button variant="ghost" size="choice" aria-pressed={row.selected} className="min-w-0 flex-1"
                  data-model-option={row.model} data-model-provider={row.provider}
                  aria-label={providerName[row.provider] + " · " + row.label + " · " + row.model} onClick={() => select(row)}>
                  <ProviderIcon provider={row.provider} />
                  <Truncate>{row.label}</Truncate>
                  {row.selected && <Check aria-hidden className="text-accent" />}
                  {row.provider === agent.provider && row.model === correction?.id
                    ? <span className="ml-auto shrink-0 text-xs text-accent">Suggested</span>
                    : row.detail && <span className="ml-auto shrink-0 text-xs font-normal text-fg-muted">{row.detail}</span>}
                </Button>
                {saved && <Button variant="ghost" size="icon-xs" aria-label={(row.favorite ? "Remove from favourites, " : "Add to favourites, ") + row.label}
                  disabled={!row.favorite && favorites.length >= 100} data-model-favorite={row.model} onClick={() => favorite(row)}>
                  <Star aria-hidden className={row.favorite ? "fill-current text-accent" : "text-fg-muted opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"} />
                </Button>}
              </div>
            )) : <p className="p-3 text-sm text-fg-muted">{typed ? "No matching models" : "Star a model to keep it here."}</p>}
          </div>
          <div className="flex shrink-0 items-center gap-1 border-t border-border px-1.5 py-1.5">
            <Button variant="ghost" size="xs" data-model-custom onClick={() => {
              if (custom) return browse(provider);
              setQuery(typed || (provider === agent.provider ? agent.model : ""));
              setCustom(true);
              setSource(provider);
              input.current?.focus();
            }}>{custom ? <><ArrowLeft aria-hidden />Back to models</> : <><Plus aria-hidden />Use a custom {providerName[provider]} ID</>}</Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
