import { type ReactNode, createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, BookOpen, Check, ChevronDown, Plus, RefreshCw, Search, Star, TriangleAlert, X } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/label";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Truncate } from "@/components/ui/truncate";
import { showSelection } from "./showSelection";
import { ReasoningColumn } from "./ReasoningColumn";
import { arrowFocus } from "../arrowFocus";
import { modelShortcut } from "../navigation/keys";
import { MODEL, supportsEffort } from "../../core/bridge/models";
import type { AgentChoice } from "../../core/types";
import { ProviderIcon } from "./ProviderIcon";
import { displayModel, effortForModel, effortLabel, modelListHeight, modelOptions, pickerRows, providerName, refreshedCatalog, sameModel, type Choice, type ModelCatalog, type ReadModels, type Source } from "./modelCatalog";

export const ModelFavorites = createContext<{ favorites: readonly Choice[]; save: (value: Choice[]) => void } | null>(null);

type Props = {
  read?: ReadModels;
  disabled?: boolean;
  children?: ReactNode;
} & (
  | { scope: "plan" | "review"; agent: AgentChoice; choose: (agent: AgentChoice) => void }
  | { scope: "text"; agent: AgentChoice | null; choose: (choice: Choice & { effort: string } | null) => void }
);

export function ModelPicker(props: Props) {
  const { read, agent, scope, disabled, children } = props;
  const initialProvider = agent?.provider ?? "codex";
  const saved = useContext(ModelFavorites);
  const favorites = saved?.favorites ?? [];
  const [opening, setOpening] = useState<"top" | "bottom">();
  const compact = scope === "plan";
  const open = !!opening;
  const [source, setSource] = useState<Source>(initialProvider);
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
  const popup = useRef<HTMLDivElement>(null);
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
        refreshFocus.current = popup.current?.contains(document.activeElement) ? document.activeElement : null;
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
    const header = button.closest('[data-slot="dialog-content"]')?.querySelector('[data-slot="dialog-header"]');
    const above = rect.top - (header?.getBoundingClientRect().bottom ?? 0);
    setOpening(scope === "text" || (scope === "review" && above < window.innerHeight - rect.bottom) ? "bottom" : "top");
    setSource(initialProvider);
    setQuery("");
    setCustomId(null);
    // Opening a review only reads the saved list. The model button can start discovery, never a turn.
    const providerList = catalog?.providers.find(p => p.provider === initialProvider);
    if (!checking && !providerList?.models.some(m => m.efforts !== undefined)) void load(true);
  }

  const provider = source === "favorites" ? initialProvider : source;
  const entry = catalog?.providers.find(p => p.provider === provider);
  const selection = catalog && agent ? modelOptions(catalog, agent) : undefined;
  const rows = custom ? [] : pickerRows(catalog, agent, favorites, source, query, selection?.suggestion);
  const current = selection?.match;
  const levels = current?.efforts;
  const staleLevel = !!agent && !supportsEffort(levels, agent.effort);
  const selectedLevel = levels?.find(level => level.id === agent?.effort);
  const effort = !agent || (levels?.length === 0 && !staleLevel) ? null
    : selectedLevel ? effortLabel(agent.effort, selectedLevel.label) : "Saved " + effortLabel(agent.effort);
  const text = agent ? displayModel(agent.model, current?.id === agent.model ? current.title : undefined) : "Follow review";
  const value = customId ?? query;
  const typed = value.trim();
  const validId = MODEL.test(typed);
  const searching = !custom && !!typed;

  const options = catalog && modelOptions(catalog, { provider, model: custom ? typed : "" });
  const problem = failed ? "Couldn’t refresh models." : options?.problem;
  // Custom guidance already includes provider-specific failures.
  const status = checking ? "Checking installed providers…" : custom && !failed ? null : problem;
  const listHint = source === "favorites" ? "Favourites"
    : entry?.source === "none" || !entry ? "Presets" : !entry.complete ? "Partial list"
    : entry.source === "saved" ? "Saved models" : "Live models";
  const warning = selection?.unlisted;
  const correction = selection?.suggestion;
  const suggestion = custom ? options?.suggestion : undefined;
  const guidance = typed && !validId ? "Enter a valid model ID of up to 100 characters."
    : options?.guidance || (options?.match ? "Listed by " + providerName[provider] + "." : "Use the exact ID from your provider.");
  // Give the portal its own space in the form. The setup menu fits above
  // the writer, leaving the comparison visible. Settings reserves a row below
  // its trigger, including when reached via a scrolled settings search.
  const fitFrame = useCallback((frame: HTMLDivElement | null) => {
    const button = trigger.current;
    const dialog = button?.closest('[data-slot="dialog-content"]');
    if (!frame || !opening || !button || !dialog) return;
    const header = dialog.querySelector('[data-slot="dialog-header"]');
    const space = dialog.querySelector<HTMLElement>("[data-model-space]");
    const pane = space?.closest<HTMLElement>("[data-settings-body]");
    const scrollTop = pane?.scrollTop;
    const resize = () => {
      const rect = button.getBoundingClientRect();
      if (space) {
        const row = space.parentElement;
        if (pane && row) {
          const bounds = pane.getBoundingClientRect();
          if (space.getBoundingClientRect().bottom > bounds.bottom || row.getBoundingClientRect().top < bounds.top) {
            row.scrollIntoView({ block: "start", behavior: "instant" });
          }
        }
        frame.style.height = space.clientHeight + "px";
      } else if (compact) {
        frame.style.height = Math.max(0, rect.top - (header?.getBoundingClientRect().bottom ?? 0) - 18) + "px";
      } else {
        const above = rect.top - (header?.getBoundingClientRect().bottom ?? 0);
        const room = (opening === "top" ? above : window.innerHeight - rect.bottom) - 16;
        const results = frame.querySelector<HTMLElement>("[data-model-list]");
        const row = results?.querySelector("[data-model-row]")?.getBoundingClientRect().height;
        const controls = results ? frame.offsetHeight - results.offsetHeight + parseFloat(getComputedStyle(results).paddingBottom) : 0;
        frame.style.height = (row ? modelListHeight(7, row, controls, room) : Math.min(room, 380)) + "px";
      }
    };
    resize();
    const sizes = new ResizeObserver(resize);
    sizes.observe(dialog);
    if (space) sizes.observe(space);
    if (button.parentElement) sizes.observe(button.parentElement);
    return () => {
      sizes.disconnect();
      if (pane && scrollTop !== undefined) pane.scrollTop = scrollTop;
    };
  }, [opening, compact]);

  // The portal can mount after the trigger renders. Run this when the list is
  // attached and when the visible results change, without scrolling the form.
  const positionList = useCallback((container: HTMLDivElement | null) => {
    list.current = container;
    if (!container || container.contains(document.activeElement)) return;
    container.scrollTop = 0;
    if (typed || custom) return;
    const checked = container.querySelector('[data-model-option][aria-pressed="true"]');
    if (checked) return showSelection(container, checked);
  }, [source, typed, catalog, custom]);

  function commit({ provider, model }: Choice, effort: string) {
    if (props.scope === "text") props.choose({ provider, model, effort });
    else props.choose({ ...props.agent, provider, model, effort });
  }
  function focusLevel() {
    const group = popup.current?.querySelector("[data-model-picker-effort]");
    const button = group?.querySelector<HTMLButtonElement>('[data-effort-level][aria-checked="true"]')
      ?? group?.querySelector<HTMLButtonElement>("[data-effort-level]");
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: "nearest" });
  }
  function select(choice: Choice) {
    const next = catalog && modelOptions(catalog, choice).match?.efforts;
    // A number shortcut can replace the focused reasoning group. Keep focus
    // on a persistent control until the new model's levels have mounted.
    if (document.activeElement?.closest("[data-model-picker-effort]")) input.current?.focus({ preventScroll: true });
    commit(choice, effortForModel(next, agent?.effort ?? "low"));
    if (!open || (!next?.length && !checking)) {
      setOpening(undefined);
      return;
    }
    if (searching || custom) browse(choice.provider);
    requestAnimationFrame(focusLevel);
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
      {(compact || (warning && agent)) && (
        <div className={cn("flex min-w-0 basis-full items-center gap-2 text-xs",
          compact ? "min-h-6 px-2 group-has-[[data-plan-writer][aria-expanded=true]]/writer:invisible" : "justify-end",
          scope === "text" && open && "invisible")}>
          {compact && <span className="shrink-0"><FieldLabel>Review writer</FieldLabel></span>}
          {warning && agent && <>
            <span data-model-unlisted className="ml-auto flex min-w-0 items-center gap-1 text-warning" role="status">
              <span className="shrink-0">Unlisted by {providerName[agent.provider]}</span>
              {scope === "text" && !correction && <Truncate>{"· " + agent.model}</Truncate>}
            </span>
            {correction && <Button size="xs" disabled={disabled} className="min-w-0 shrink" onClick={() => {
              select({ provider: agent.provider, model: correction.id });
              trigger.current?.focus();
            }}>
              <Truncate>{"Use " + displayModel(correction.id, correction.title)}</Truncate>
            </Button>}
          </>}
        </div>
      )}
      <div className={cn("flex min-w-0 items-center gap-1", children && "w-full")}>
        <PopoverTrigger render={
          <Button ref={trigger} variant={scope === "text" ? "outline" : "ghost"} disabled={disabled} className="min-w-0 flex-1"
            aria-label={(scope === "text" ? "Short writing tasks model, " : "Choose model, ") + (agent ? providerName[agent.provider] + " " + agent.model + (effort ? ", " + effort : "") : text) + (warning ? ", unlisted" : "")}
            {...{ ["data-" + scope + "-writer"]: "", ["data-" + scope + "-model"]: agent?.model ?? "review" }}>
            {agent ? <ProviderIcon provider={agent.provider} /> : <BookOpen aria-hidden />}
            <Truncate className="flex-1 text-left">{text || "Choose model"}</Truncate>
            {effort && agent && <Truncate className="max-w-meter text-xs text-fg-muted" {...{ ["data-" + scope + "-effort"]: agent.effort }}>{effort}</Truncate>}
            {(warning || staleLevel) && <TriangleAlert aria-hidden className="text-warning" />}
            <ChevronDown aria-hidden />
          </Button>
        } />
        {children}
      </div>
      <PopoverContent ref={popup} size={compact ? "lg" : "picker"} align={scope === "text" ? "end" : "start"} side={opening ?? (compact ? "top" : "bottom")}
        alignOffset={compact ? ({ positioner }) => ((trigger.current?.parentElement?.clientWidth ?? positioner.width) - positioner.width) / 2 : 0}
        initialFocus={input} aria-label="Choose model" data-model-picker
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter") event.stopPropagation();
          if (event.defaultPrevented) return;
          if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && !custom && /^[1-9]$/.test(event.key)) {
            const row = rows[Number(event.key) - 1];
            if (row) { event.preventDefault(); event.stopPropagation(); select(row); }
            return;
          }
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          const el = event.target as HTMLElement;
          const providers = el.closest("[data-model-sources]");
          if (providers && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
            event.preventDefault();
            const next = event.key === "ArrowRight" ? el.nextElementSibling : el.previousElementSibling;
            (next instanceof HTMLButtonElement ? next : input.current)?.focus();
            return;
          }
          if (event.key === "ArrowLeft" && el === input.current && !value && !custom && !event.shiftKey) {
            event.preventDefault();
            popup.current?.querySelector<HTMLButtonElement>('[data-model-sources] [aria-pressed=true]')?.focus();
            return;
          }
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (providers) arrowFocus(event, "[data-model-sources] button");
            else move(event.key === "ArrowDown" ? 1 : -1);
          }
          // Options and stars take real focus. Return it before the browser processes the
          // edit so selection, deletion and undo still belong to the native input.
          if (list.current?.contains(el) && (event.key === "Backspace" || event.key === "Delete" ||
            (event.key.length === 1 && event.key !== " "))) {
            input.current?.focus({ preventScroll: true });
          }
          if (event.key === "ArrowRight" && !custom && !event.shiftKey) {
            if (el.hasAttribute("data-model-option")) {
              event.preventDefault();
              el.click();
            } else if (el === input.current && input.current.selectionStart === value.length) {
              event.preventDefault();
              if (searching && rows[0]) select(rows[0]);
              else focusLevel();
            }
          }
          if (event.key === "ArrowLeft" && el.hasAttribute("data-model-favorite")) {
            event.preventDefault();
            el.closest("[data-model-row]")?.querySelector<HTMLButtonElement>("[data-model-option]")?.focus();
          }
        }}>
        <div ref={fitFrame} className="group/picker -m-3 flex min-h-0 flex-col">
          <div className="flex min-h-0 flex-1">
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <div data-model-sources role="group" aria-label="Browse models" className="flex shrink-0 flex-wrap items-center gap-0.5 px-1.5 py-1">
                {(["favorites", "codex", "claudeAgent"] as const).map(key => (
                  <Button key={key} variant="ghost" size="xs" className="grow"
                    aria-label={key === "favorites" ? "Favourites" : providerName[key]} aria-pressed={!custom && !searching && source === key}
                    {...{ ["data-" + scope + "-provider"]: key }} onClick={() => browse(key)}>
                    {key === "favorites" ? <>{!compact && <Star aria-hidden />}Favourites</> : <><ProviderIcon provider={key} />{providerName[key]}</>}
                  </Button>
                ))}
              </div>
              <div className="mx-2 flex min-h-10 shrink-0 items-center gap-2 border-b border-border px-1 focus-within:border-accent">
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
              {props.scope === "text" && !custom && !searching && (
                <div className="shrink-0 border-b border-border px-1.5 py-1">
                  <Button variant="ghost" size="choice" data-follow-review aria-pressed={!agent}
                    onClick={() => { props.choose(null); setOpening(undefined); }}>
                    <span className="grid gap-0.5">
                      <span className="flex items-center gap-1.5">
                        <BookOpen aria-hidden /> Follow review
                        {!agent && <Check aria-hidden className="size-3.5 text-accent" />}
                      </span>
                      <span className="text-xs font-normal text-fg-muted">Terra for Codex, Sonnet for Claude.</span>
                    </span>
                  </Button>
                </div>
              )}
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
                    <span>{listHint}</span>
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
                      <span className="min-w-0 wrap-anywhere">Use {displayModel(suggestion.id, suggestion.title)}</span>
                      <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs font-normal text-accent group-focus-visible/button:hidden">
                        {!compact && "Suggested"}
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
                      aria-keyshortcuts={index < 9 ? `Control+${index + 1} Meta+${index + 1}` : undefined}
                      aria-label={providerName[row.provider] + " · " + row.label + " · " + row.model} onClick={() => select(row)}>
                      <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-1.5">
                        <span className="flex min-w-0 items-center gap-1.5 font-normal wrap-anywhere">
                          {row.label}
                          {row.selected && <Check aria-hidden className="size-3.5 text-accent" />}
                        </span>
                        <span className="flex flex-wrap items-center gap-x-1.5 text-xs font-normal text-fg-muted">
                          {(searching || source === "favorites") && <span>{providerName[row.provider]}</span>}
                          {row.detail === "Unlisted" ? <span className="text-warning">Unlisted</span>
                            : row.provider === agent?.provider && row.model === selection?.suggestion?.id
                            ? <span className="text-accent">Suggested</span>
                            : row.detail}
                        </span>
                      </span>
                      {!searching && index < 9 &&
                        <span aria-hidden className="text-fg-muted group-focus-visible/button:hidden"><Kbd>{modelShortcut(index)}</Kbd></span>}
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
                )) : <p role="status" className="px-2 py-3 text-center text-xs text-fg-muted">{typed ? "Check the spelling or use a custom " + providerName[provider] + " ID." : "Star a model to keep it here."}</p>}
              </div>
            </div>
            <ReasoningColumn model={text} writer={scope !== "text"} provider={agent?.provider} unlisted={warning} value={agent?.effort} levels={levels} checking={checking}
              choose={id => { if (agent) commit(agent, id); }} back={() => input.current?.focus()} />
          </div>
          <div className="flex shrink-0 items-center gap-1 border-t border-border p-1.5">
            <Button variant="ghost" size="xs" data-model-custom onClick={() => {
              setCustomId(custom ? null : typed || (provider === agent?.provider ? agent.model : ""));
              input.current?.focus();
            }}>{custom ? <><ArrowLeft aria-hidden />Back to models</> : <><Plus aria-hidden />Custom {providerName[provider]} ID</>}</Button>
            {read && <Button variant={problem && !checking ? "outline" : "ghost"} size="xs" className="ml-auto" aria-disabled={checking}
              aria-label={problem && !checking ? "Retry model refresh" : "Refresh available models"} onClick={() => { if (!checking) void load(true); }} data-check-models>
              <RefreshCw aria-hidden className={checking ? "motion-safe:animate-spin" : ""} />{problem && !checking ? "Retry" : "Refresh"}
            </Button>}
            <Button variant="ghost" size="xs" onClick={() => setOpening(undefined)} data-model-done>Done</Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
