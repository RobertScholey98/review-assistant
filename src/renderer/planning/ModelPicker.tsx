import { type ReactNode, createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, Check, ChevronDown, Plus, RefreshCw, Search, Star, TriangleAlert, X } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Truncate } from "@/components/ui/truncate";
import { MODEL } from "../../core/bridge/models";
import type { AgentChoice } from "../../core/types";
import { ProviderIcon } from "./ProviderIcon";
import { displayModel, modelListHeight, modelOptions, pickerRows, providerName, refreshedCatalog, sameModel, type Choice, type ModelCatalog, type ReadModels, type Source } from "./modelCatalog";

export const ModelFavorites = createContext<{ favorites: readonly Choice[]; save: (value: Choice[]) => void } | null>(null);

type Props = {
  read?: ReadModels;
  scope: "plan" | "review";
  agent: AgentChoice;
  choose: (agent: AgentChoice) => void;
  disabled?: boolean;
  children?: ReactNode;
};

export function ModelPicker({ read, agent, choose, scope, disabled, children }: Props) {
  const saved = useContext(ModelFavorites);
  const favorites = saved?.favorites ?? [];
  // Keep the trigger and its warning in place if discovery changes the list mid-search.
  const [opening, setOpening] = useState<{
    selection?: ReturnType<typeof modelOptions>;
    side: "top" | "bottom" | "right";
    space?: HTMLElement;
    room: number;
  }>();
  const open = !!opening;
  const [source, setSource] = useState<Source>(agent.provider);
  const [query, setQuery] = useState("");
  const [customId, setCustomId] = useState<string | null>(null);
  const custom = customId !== null;
  const [catalog, setCatalog] = useState<ModelCatalog>();
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const refreshFocus = useRef<Element | null>(null);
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
      if (result.ok) {
        refreshFocus.current = list.current?.contains(document.activeElement) ? document.activeElement : null;
        setCatalog(previous => refreshedCatalog(previous, result.data));
      } else setFailed(true);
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

  // Discovery can finish while navigating results. Keep the focused row
  // visible after a reorder, or return to search if the row disappeared.
  useLayoutEffect(() => {
    const focused = refreshFocus.current;
    refreshFocus.current = null;
    if (!focused || !open) return;
    if (document.activeElement === focused) focused.scrollIntoView({ block: "nearest" });
    else if (document.activeElement === document.body) input.current?.focus({ preventScroll: true });
  }, [catalog, open]);

  function toggle(next: boolean) {
    if (!next) return setOpening(undefined);
    const button = trigger.current;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const dialog = button.closest('[data-slot="dialog-content"]');
    const header = dialog?.querySelector('[data-slot="dialog-header"]');
    const space = dialog?.querySelector<HTMLElement>("[data-model-space]");
    const above = rect.top - (header?.getBoundingClientRect().bottom ?? 0);
    const below = window.innerHeight - rect.bottom;
    const room = Math.max(above, below) - 14; // Trigger gap and an inset from the title or viewport edge.
    setOpening(space ? {
      selection, side: "right", space, room: space.clientHeight - 24,
    } : {
      selection, room, side: above >= below ? "top" : "bottom",
    });
    setSource(agent.provider);
    setQuery("");
    setCustomId(null);
    // Opening a review only reads the saved list. The model button can start discovery, never a turn.
    if (!checking && !catalog?.providers.some(p => p.models.length)) void load(true);
  }

  const space = opening?.space;
  useLayoutEffect(() => {
    if (!space) return;
    const sizes = new ResizeObserver(() => {
      const room = space.clientHeight - 24;
      setOpening(prev => prev?.space === space && prev.room !== room ? { ...prev, room } : prev);
    });
    sizes.observe(space);
    return () => sizes.disconnect();
  }, [space]);

  const provider = source === "favorites" ? agent.provider : source;
  const entry = catalog?.providers.find(p => p.provider === provider);
  const selection = catalog && modelOptions(catalog, agent);
  const rows = custom ? [] : pickerRows(catalog, agent, favorites, source, query, selection?.suggestion);
  const triggerSelection = opening ? opening.selection : selection;
  const current = triggerSelection?.match;
  const text = displayModel(agent.model, current?.id === agent.model ? current.title : undefined);
  const value = customId ?? query;
  const typed = value.trim();
  const validId = MODEL.test(typed);
  const searching = !custom && !!typed;

  // Keep search on the same baseline through filtering and refresh. The
  // standalone picker can still open upwards, so freeze its height there.
  const fitFrame = useCallback((frame: HTMLDivElement | null) => {
    if (!opening || !frame) return;
    if (opening.side !== "bottom" && frame.style.height && frame.style.maxHeight === opening.room + "px") return;
    const results = frame.querySelector<HTMLElement>("[data-model-list]");
    const row = results?.firstElementChild;
    const height = row?.getBoundingClientRect().height;
    frame.style.maxHeight = opening.room + "px";
    frame.style.height = "";
    if (!results || !height) return;
    if (!rows.length) {
      frame.style.height = Math.ceil(frame.getBoundingClientRect().height) + "px";
      return;
    }
    const chrome = frame.getBoundingClientRect().height - results.getBoundingClientRect().height + parseFloat(getComputedStyle(results).paddingBottom);
    // A short catalogue still needs room for the custom choice and its correction.
    const count = opening.side === "bottom" ? rows.length : Math.max(5, rows.length);
    frame.style.height = modelListHeight(count, height, chrome, opening.room) + "px";
  }, [opening, rows.length, source, searching, customId, checking, failed, catalog]);

  const options = catalog && modelOptions(catalog, { ...agent, provider, model: custom ? typed : "" });
  const problem = failed ? "Couldn’t refresh models." : options?.problem;
  // Custom guidance already includes provider-specific failures.
  const status = checking ? "Checking installed providers…" : custom && !failed ? null : problem;
  const listHint = source === "favorites" ? "Favourites"
    : entry?.source === "none" || !entry ? "Presets" : !entry.complete ? "Partial list"
    : entry.source === "saved" ? "Saved models" : "Live models";
  const warning = triggerSelection?.unlisted;
  const correction = triggerSelection?.suggestion;
  const suggestion = custom ? options?.suggestion : undefined;
  const guidance = typed && !validId ? "Enter a valid model ID of up to 100 characters."
    : options?.guidance || (options?.match ? "Listed by " + providerName[provider] + "." : "Use the exact ID from your provider.");
  // The portal can mount after the trigger renders. Run this when the list is
  // attached and when the visible results change, without scrolling the form.
  const positionList = useCallback((container: HTMLDivElement | null) => {
    list.current = container;
    if (!container || container.contains(document.activeElement)) return;
    container.scrollTop = 0;
    if (typed || custom) return;
    const checked = container.querySelector('[data-model-option][aria-pressed="true"]');
    if (!checked) return;
    // The positioner can shrink the list again after it chooses a side.
    const sizes = new ResizeObserver(() => {
      if (container.contains(document.activeElement)) return;
      const bottom = checked.getBoundingClientRect().bottom - container.getBoundingClientRect().bottom;
      if (bottom > 0) container.scrollTop += Math.ceil(bottom);
    });
    sizes.observe(container);
    return () => sizes.disconnect();
  }, [source, typed, catalog, custom]);

  function select(choice: Choice) {
    choose({ ...agent, provider: choice.provider, model: choice.model });
    setOpening(undefined);
  }
  function browse(next: Source) {
    setSource(next);
    setQuery("");
    setCustomId(null);
    input.current?.focus();
  }
  function move(direction: number) {
    const buttons = Array.from(list.current?.querySelectorAll<HTMLButtonElement>(
      custom ? "[data-model-suggestion], [data-model-apply]:enabled" : "[data-model-option]",
    ) ?? []);
    const index = buttons.findIndex(el => custom ? el === document.activeElement : el.parentElement?.contains(document.activeElement));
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
      <div className={cn("flex min-w-0 items-center gap-1", children && "w-full")}>
        <PopoverTrigger render={
          <Button ref={trigger} variant="ghost" disabled={disabled} className={cn("min-w-0 max-w-picker shrink", children && "flex-1")}
            aria-label={"Choose model, " + providerName[agent.provider] + " " + agent.model + (warning ? ", unlisted" : "")}
            {...{ ["data-" + scope + "-writer"]: "", ["data-" + scope + "-model"]: agent.model }}>
            <ProviderIcon provider={agent.provider} />
            <Truncate className={children ? "flex-1 text-left" : undefined}>{text || "Choose model"}</Truncate>
            {warning && <TriangleAlert aria-hidden className="text-warning" />}
            <ChevronDown aria-hidden />
          </Button>
        } />
        {children}
      </div>
      {warning && (
        <div className={cn("flex min-w-0 basis-full items-center gap-2 px-2 text-xs", scope === "plan" ? "order-first" : "order-last flex-wrap")} data-model-unlisted>
          <span className="text-warning" role="status">Model isn’t listed by {providerName[agent.provider]}.</span>
          {correction && <span className={cn("min-w-0", open && "invisible")}><Button size="xs" disabled={disabled} className="max-w-full" onClick={() => {
            select({ provider: agent.provider, model: correction.id });
            trigger.current?.focus();
          }}>
            <Truncate>{"Use " + displayModel(correction.id, correction.title)}</Truncate>
          </Button></span>}
        </div>
      )}
      <PopoverContent size={space ? "lg" : "sm"} align="start" side={opening?.side ?? "bottom"}
        sideOffset={space ? ({ positioner }) => {
          const pane = space.getBoundingClientRect();
          return pane.left - (trigger.current?.getBoundingClientRect().right ?? pane.left) + (pane.width - positioner.width) / 2;
        } : undefined}
        alignOffset={space ? () => space.getBoundingClientRect().top + 12 - (trigger.current?.getBoundingClientRect().top ?? 0) : undefined}
        initialFocus={input} aria-label="Choose model" data-model-picker
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter") event.stopPropagation();
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            move(event.key === "ArrowDown" ? 1 : -1);
          }
          const el = event.target as HTMLElement;
          // Options and stars take real focus. Return it before the browser processes the
          // edit so selection, deletion and undo still belong to the native input.
          if (list.current?.contains(el) && (event.key === "Backspace" || event.key === "Delete" ||
            (event.key.length === 1 && event.key !== " "))) {
            input.current?.focus({ preventScroll: true });
          }
          if (event.key === "ArrowRight" && el.hasAttribute("data-model-option")) {
            event.preventDefault();
            el.closest("[data-model-row]")?.querySelector<HTMLButtonElement>("[data-model-favorite]")?.focus();
          }
          if (event.key === "ArrowLeft" && el.hasAttribute("data-model-favorite")) {
            event.preventDefault();
            el.closest("[data-model-row]")?.querySelector<HTMLButtonElement>("[data-model-option]")?.focus();
          }
        }}>
        <div ref={fitFrame} className="group/picker -m-3 flex min-h-0 flex-col">
          {space && <div className="flex min-w-0 shrink-0 items-center gap-2 pt-2 pr-2 pl-3">
            <h3 className="shrink-0 text-base font-semibold">Writer model</h3>
            <div className="ml-auto flex min-w-0 items-center gap-1.5 text-xs text-fg-muted">
              <span>Selected</span>
              <ProviderIcon provider={agent.provider} />
              <Truncate className="font-mono">{agent.model}</Truncate>
            </div>
            <Button size="xs" variant="ghost" onClick={() => setOpening(undefined)} aria-label="Close model picker">
              <Kbd>Esc</Kbd><X aria-hidden />
            </Button>
          </div>}
          <div className="mx-1.5 mt-1.5 flex h-8 shrink-0 items-center gap-2 rounded-md bg-card px-2 inset-ring inset-ring-border-strong focus-within:inset-ring-2 focus-within:inset-ring-ring">
            {custom ? <ProviderIcon provider={provider} /> : <Search className="size-4 shrink-0 text-fg-muted" aria-hidden />}
            <input ref={input} className="h-7 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-fg-muted" value={value} spellCheck={false} autoComplete="off" data-model-search
              aria-label={custom ? "Custom model ID" : "Search models"} placeholder={custom ? "Enter a " + providerName[provider] + " model ID" : "Search all models…"}
              aria-description={custom && validId ? "Enter uses the exact ID as typed." : searching && rows[0]
                ? "Enter chooses " + providerName[rows[0].provider] + " " + rows[0].label + "." : undefined}
              onChange={e => custom ? setCustomId(e.target.value) : setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing || e.keyCode === 229 || e.key !== "Enter") return;
                e.preventDefault();
                if (custom) {
                  if (validId) select({ provider, model: typed });
                } else if (!typed) {
                  setOpening(undefined);
                } else if (rows[0]) select(rows[0]);
              }} />
            <div className="size-6 shrink-0">
              {value && <Button variant="ghost" size="icon-xs" aria-label="Clear" onClick={() => { if (custom) setCustomId(""); else setQuery(""); input.current?.focus(); }}><X /></Button>}
            </div>
          </div>
          <div className={cn("flex min-h-0 grow", space ? "mt-2 border-t border-border" : "flex-col")}>
            <div role="group" aria-label="Browse models" className={cn("flex shrink-0 gap-1 p-1.5", space && "flex-col border-r border-border bg-canvas")}>
              {(["codex", "claudeAgent", "favorites"] as const).map(key => (
                <Button key={key} variant="ghost" size={space ? "choice" : "xs"} className={space ? undefined : "flex-1"} aria-pressed={!custom && !searching && source === key}
                  {...{ ["data-" + scope + "-provider"]: key }} onClick={() => browse(key)}>
                  {key === "favorites" ? <><Star aria-hidden />Favourites</> : <><ProviderIcon provider={key} />{providerName[key]}</>}
                </Button>
              ))}
            </div>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <div className="flex min-h-7 shrink-0 items-center gap-1.5 px-3 py-1 text-xs text-fg-muted">
                {status ? (
                  <span role="status" data-model-status={custom ? undefined : ""} className={checking ? "" : "flex min-w-0 items-center gap-1.5 font-medium text-warning"}>
                    {!checking && <TriangleAlert aria-hidden className="size-3.5 shrink-0" />}
                    <span className="max-h-16 overflow-y-auto wrap-anywhere">{status}</span>
                  </span>
                ) : custom ? (
                  <div>
                    <p className="font-medium text-fg">Custom {providerName[provider]} ID</p>
                    {options?.provenance}
                  </div>
                ) : searching ? <span role="status" className="font-medium text-fg">All providers · {rows.length} {rows.length === 1 ? "match" : "matches"}</span>
                  : <>
                    <span>{listHint}{source !== "favorites" && " · " + providerName[provider]}</span>
                    {rows.length > 0 && <span className="ml-auto">{rows.length} {rows.length === 1 ? "model" : "models"}</span>}
                  </>}
              </div>
              <div ref={positionList} data-model-list className="min-h-7 grow overflow-y-auto overscroll-contain px-1.5 pb-1.5">
                {custom ? (
                  <div className="grid min-w-0 gap-1.5 p-1.5">
                    <p role="status" data-model-status className={cn("pb-1 text-xs wrap-anywhere", (typed && !validId || options?.unlisted) && "text-warning")}>
                      {suggestion && validId && !options?.problem
                        ? <>This ID isn’t listed. Did you mean <bdi className="inline-block max-w-full font-mono">{suggestion.id}?</bdi></>
                        : guidance}
                    </p>
                    {suggestion && <Button variant="outline" size="choice" className="min-w-0" onClick={() => select({ provider, model: suggestion.id })} data-model-suggestion>
                      <ProviderIcon provider={provider} />
                      <Truncate>{"Use " + displayModel(suggestion.id, suggestion.title)}</Truncate>
                      <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs font-normal text-accent group-focus-visible/button:hidden">
                        Suggested
                        <span aria-hidden className="hidden group-has-[[data-model-search]:focus]/picker:flex"><Kbd>↓</Kbd></span>
                      </span>
                      <span aria-hidden className="ml-auto hidden group-focus-visible/button:flex"><Kbd>Enter</Kbd></span>
                    </Button>}
                    <Button variant="ghost" size="choice" className="min-w-0" disabled={!validId} onClick={() => select({ provider, model: typed })} data-model-apply>
                      <span className="min-w-0 text-xs wrap-anywhere">{validId ? "Use " + typed + " as typed" : "Use model ID"}</span>
                      {validId && <span aria-hidden className="ml-auto hidden shrink-0 group-has-[[data-model-search]:focus]/picker:flex group-focus/button:flex"><Kbd>Enter</Kbd></span>}
                    </Button>
                  </div>
                ) : rows.length ? rows.map((row, index) => (
                  <div key={row.provider + "/" + row.model} data-model-row className={cn("group relative flex min-w-0 items-center rounded-md focus-within:bg-hover",
                    searching && index === 0 && "group-has-[[data-model-search]:focus]/picker:bg-hover")}>
                    <Button variant="ghost" size="choice" aria-pressed={row.selected} className="min-w-0 flex-1"
                      data-model-option={row.model} data-model-provider={row.provider}
                      aria-label={providerName[row.provider] + " · " + row.label + " · " + row.model} onClick={() => select(row)}>
                      <ProviderIcon provider={row.provider} />
                      <span className="flex min-w-0 flex-1 items-center gap-1.5">
                        <Truncate className="font-normal">{row.label}</Truncate>
                        {row.selected && <Check aria-hidden className="size-3.5 text-accent" />}
                      </span>
                      {row.detail === "Unlisted" ? <span className="shrink-0 text-xs text-warning">Unlisted</span>
                        : searching ? <span className="shrink-0 text-xs font-normal text-fg-muted">{providerName[row.provider]}</span>
                        : row.provider === agent.provider && row.model === selection?.suggestion?.id
                        ? <span className="shrink-0 text-xs text-accent">Suggested</span>
                        : row.detail && <span className="shrink-0 text-xs font-normal text-fg-muted">{row.detail}</span>}
                      <span aria-hidden className={cn("hidden shrink-0 group-focus-visible/button:flex",
                        searching && index === 0 && "group-has-[[data-model-search]:focus]/picker:flex")}><Kbd>Enter</Kbd></span>
                      {saved && <span aria-hidden className="w-6 shrink-0" />}
                    </Button>
                    {saved && (
                      <div className="absolute right-1 flex">
                        <Button variant="ghost" size="icon-xs" aria-label={(row.favorite ? "Remove from favourites, " : "Add to favourites, ") + row.label}
                          disabled={!row.favorite && favorites.length >= 100} data-model-favorite={row.model} onClick={() => favorite(row)}>
                          <Star aria-hidden className={row.favorite ? "fill-current text-accent" : "text-fg-muted opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"} />
                        </Button>
                      </div>
                    )}
                  </div>
                )) : <p role="status" className="px-2 py-3 text-center text-xs text-fg-muted">{typed ? "No matching models" : "Star a model to keep it here."}</p>}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1 border-t border-border p-1.5">
            <Button variant="ghost" size="xs" data-model-custom onClick={() => {
              setCustomId(custom ? null : typed || (provider === agent.provider ? agent.model : ""));
              input.current?.focus();
            }}>{custom ? <><ArrowLeft aria-hidden />Back to models</> : <><Plus aria-hidden />Use a custom {providerName[provider]} ID</>}</Button>
            {read && <Button variant={problem && !checking ? "outline" : "ghost"} size="xs" className="ml-auto" aria-disabled={checking}
              aria-label={problem && !checking ? "Retry model refresh" : "Refresh available models"} onClick={() => { if (!checking) void load(true); }} data-check-models>
              <RefreshCw aria-hidden className={checking ? "motion-safe:animate-spin" : ""} />{problem && !checking ? "Retry" : "Refresh"}
            </Button>}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
