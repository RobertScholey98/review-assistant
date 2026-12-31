import { type ReactNode, createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, BookOpen, Check, ChevronDown, Plus, RefreshCw, Search, Star, TriangleAlert, X } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/label";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Truncate } from "@/components/ui/truncate";
import { showSelection } from "./showSelection";
import { AllowedLevels, writerSummary } from "./AllowedLevels";
import { ReasoningColumn } from "./ReasoningColumn";
import { arrowFocus } from "../arrowFocus";
import { modelShortcut } from "../navigation/keys";
import { MODEL, supportsEffort, type WriterModel } from "../../core/bridge/models";
import { modelDefaultKey, type AppSettings } from "../../core/prefs";
import type { AgentChoice } from "../../core/types";
import { ProviderIcon } from "./ProviderIcon";
import { displayModel, effortForModel, effortLabel, modelListHeight, modelOptions, pickerRows, providerName, sameModel, type Choice, type ReadModels, type Source } from "./modelCatalog";
import { useProviders } from "./providerCache";
import { adrift, focused as focusedIn, viewOf } from "../panes/windows";
import { useUnsaved } from "../closing";

export const ModelPreferences = createContext<{ settings: AppSettings; saveFavorites: (value: Choice[]) => void } | null>(null);

type Props = {
  read?: ReadModels;
  disabled?: boolean;
  children?: ReactNode;
} & (
  | { scope: "plan" | "review" | "chat"; agent: AgentChoice; choose: (agent: AgentChoice) => void }
  | { scope: "text" | "orchestrator"; agent: AgentChoice | null; choose: (choice: Choice & { effort: string } | null) => void }
  | { scope: "writers"; choices: readonly WriterModel[]; choose: (choices: WriterModel[] | null) => void }
  | { scope: "default"; agent: AgentChoice; choose: (agent: AgentChoice) => void; automatic: boolean; reset: () => void }
);

export function ModelPicker(props: Props) {
  const { read, scope, disabled, children } = props;
  const multiple = props.scope === "writers" ? props : null;
  const [draft, setDraft] = useState<readonly WriterModel[]>([]);
  const [preview, setPreview] = useState<WriterModel | null>(null);
  const agent = props.scope === "writers" ? preview : props.agent;
  const initialProvider = (multiple ? multiple.choices[0] : agent)?.provider ?? "codex";
  const saved = useContext(ModelPreferences);
  const favorites = saved?.settings.favoriteModels ?? [];
  const inSettings = !!multiple || scope === "text" || scope === "orchestrator" || scope === "default";
  const locked = props.scope === "default" ? props.agent.provider : undefined;
  const [opening, setOpening] = useState<"top" | "bottom">();
  const compact = scope === "plan";
  const open = !!opening;
  const [source, setSource] = useState<Source>(initialProvider);
  const [query, setQuery] = useState("");
  const [customId, setCustomId] = useState<string | null>(null);
  const custom = customId !== null;
  const refreshFocus = useRef<Element | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const rememberFocus = useCallback(() => {
    const active = focusedIn(popup.current);
    refreshFocus.current = popup.current?.contains(active) ? active : null;
  }, []);
  const { catalog, checking, failed, refresh } = useProviders(read, rememberFocus);

  useLayoutEffect(() => {
    if (custom) input.current?.select();
  }, [custom]);

  // Discovery can finish while navigating results. Keep the focused row
  // visible after a reorder, or return to search if the row disappeared.
  useLayoutEffect(() => {
    const focused = refreshFocus.current;
    refreshFocus.current = null;
    if (!focused || !open) return;
    if (focusedIn(focused) === focused) focused.scrollIntoView({ block: "nearest" });
    else if (adrift(input.current)) input.current?.focus({ preventScroll: true });
  }, [catalog, open]);

  function toggle(next: boolean) {
    if (!next) return setOpening(undefined);
    const button = trigger.current;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const header = button.closest('[data-slot="dialog-content"]')?.querySelector('[data-slot="dialog-header"]');
    const above = rect.top - (header?.getBoundingClientRect().bottom ?? 0);
    setOpening(inSettings || (scope === "review" && above < viewOf(button).innerHeight - rect.bottom) ? "bottom" : "top");
    if (multiple) {
      setDraft(multiple.choices);
      setPreview(multiple.choices[0] ?? firstModel(initialProvider, []));
    }
    setSource(multiple?.choices.length ? "favorites" : initialProvider);
    setQuery("");
    setCustomId(null);
    if (!catalog && !checking && !failed) void refresh?.();
  }

  const provider = locked ?? (source === "favorites" ? initialProvider : source);
  const entry = catalog?.providers.find(p => p.provider === provider);
  const selection = catalog && agent ? modelOptions(catalog, agent) : undefined;
  // Keep provider rows stationary while ticking levels. The Allowed tab follows the draft.
  const pinnedRows = multiple ? (source === "favorites" ? draft : multiple.choices) : favorites;
  const rows = custom ? [] : pickerRows(catalog, agent, pinnedRows, source, query, selection?.suggestion, locked);
  const current = selection?.match;
  const levels = current?.efforts;
  const staleLevel = !multiple && !!agent && !supportsEffort(levels, agent.effort);
  const selectedLevel = levels?.find(level => level.id === agent?.effort);
  const effort = multiple || !agent || (levels?.length === 0 && !staleLevel) ? null
    : selectedLevel ? effortLabel(agent.effort, selectedLevel.label) : "Saved " + effortLabel(agent.effort);
  const text = agent ? displayModel(agent.model, current?.id === agent.model ? current.title : undefined) : scope === "orchestrator" ? "Follow writer" : "Follow review";
  const value = customId ?? query;
  const typed = value.trim();
  // An ID typed in full is lost with the page. A search is not worth a question, and closing the list drops both.
  useUnsaved(open && custom && typed !== "" && typed !== agent?.model);
  const validId = MODEL.test(typed);
  const searching = !custom && !!typed;

  const options = catalog && modelOptions(catalog, { provider, model: custom ? typed : "" });
  const problem = failed ? "Couldn’t refresh models." : options?.problem;
  // Custom guidance already includes provider-specific failures.
  const status = checking ? entry?.models.length ? null : "Checking installed providers…" : custom && !failed ? null
    : problem && entry?.source === "saved" && entry.models.length ? problem + " Using saved models." : problem;
  const savedList = multiple ? "Allowed" : "Favourites";
  const listHint = source === "favorites" ? savedList
    : entry?.source === "none" || !entry ? "Presets" : entry.source === "saved" ? "Saved models"
    : !entry.complete ? "Partial list" : "Live models";
  const warning = !multiple && selection?.unlisted;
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
    const space = button.closest("[data-setting]")?.querySelector<HTMLElement>("[data-model-space]");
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
        const room = (opening === "top" ? above : viewOf(button).innerHeight - rect.bottom) - 16;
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
    if (!container || container.contains(focusedIn(container))) return;
    container.scrollTop = 0;
    if (typed || custom) return;
    const checked = container.querySelector('[data-model-option][aria-pressed="true"]');
    if (checked) return showSelection(container, checked);
  }, [source, typed, catalog, custom]);

  function commit({ provider, model }: Choice, effort: string) {
    if (props.scope === "writers") setPreview({ provider, model, effort });
    else if (props.scope === "text" || props.scope === "orchestrator") props.choose({ provider, model, effort });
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
    if (locked && choice.provider !== locked) return;
    const next = catalog && modelOptions(catalog, choice).match?.efforts;
    // A number shortcut can replace the focused reasoning group. Keep focus
    // on a persistent control until the new model's levels have mounted.
    if (focusedIn(input.current)?.closest("[data-model-picker-effort]")) input.current?.focus({ preventScroll: true });
    const pinned = saved?.settings[modelDefaultKey[choice.provider]];
    const current = agent && sameModel(choice, agent);
    const previous = current || (!locked && agent?.provider === choice.provider) ? agent?.effort : undefined;
    const effort = pinned?.model === choice.model && !current
      ? pinned.effort : effortForModel(next, previous ?? next?.find(level => level.isDefault)?.id ?? "low");
    commit(choice, effort);
    if (!open || (!multiple && !next?.length && !checking)) {
      setOpening(undefined);
      return;
    }
    if (searching || custom) browse(choice.provider, true);
    requestAnimationFrame(focusLevel);
  }
  function firstModel(next: Source, choices: readonly WriterModel[]) {
    const saved = choices.find(row => next === "favorites" || row.provider === next);
    if (saved) return saved;
    const first = pickerRows(catalog, null, [], next, "")[0];
    return first ? { provider: first.provider, model: first.model, effort: "" } : null;
  }
  function browse(next: Source, keepModel = false) {
    if (multiple && !keepModel) setPreview(firstModel(next, draft));
    setSource(next);
    setQuery("");
    setCustomId(null);
    input.current?.focus();
  }
  function move(direction: number) {
    const buttons = Array.from(list.current?.querySelectorAll<HTMLButtonElement>(
      custom ? "[data-model-suggestion], [data-model-apply]:enabled" : "[data-model-option]",
    ) ?? []);
    const active = focusedIn(list.current);
    const index = buttons.findIndex(el => custom ? el === active : el.parentElement?.contains(active));
    const next = index < 0 ? direction < 0 ? buttons.length - 1 : 0 : index + direction;
    (buttons[next] ?? input.current)?.focus();
  }
  function favorite(row: typeof rows[number]) {
    if (!saved) return;
    // Removing the focused star from Favourites also removes its entire row.
    if (source === "favorites" && !typed && row.favorite) input.current?.focus();
    saved.saveFavorites(row.favorite ? favorites.filter(f => !sameModel(f, row))
      : [...favorites, { provider: row.provider, model: row.model }]);
  }

  return (
    <Popover open={open} onOpenChange={toggle}>
      {(compact || (warning && agent && scope !== "chat")) && (
        <div className={cn("flex min-w-0 basis-full items-center gap-2 text-xs",
          compact ? "min-h-6 px-2 group-has-[[data-plan-writer][aria-expanded=true]]/writer:invisible" : "justify-end",
          inSettings && open && "invisible")}>
          {compact && <span className="shrink-0"><FieldLabel>Review writer</FieldLabel></span>}
          {warning && agent && <>
            <span data-model-unlisted className="ml-auto flex min-w-0 items-center gap-1 text-warning" role="status">
              <span className="shrink-0">Unlisted by {providerName[agent.provider]}</span>
              {inSettings && !correction && <Truncate>{"· " + agent.model}</Truncate>}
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
          <Button ref={trigger} variant={inSettings ? "outline" : "ghost"} disabled={disabled} className="min-w-0 flex-1"
            data-settings-model={inSettings ? "" : undefined}
            aria-label={multiple ? "Allowed writers, " + writerSummary(multiple.choices) : (locked ? "Default model, " : scope === "orchestrator" ? "Review orchestrator model, " : scope === "text" ? "Short writing tasks model, " : "Choose model, ") + (agent ? providerName[agent.provider] + " " + agent.model + (effort ? ", " + effort : "") : text) + (warning ? ", unlisted" : "")}
            {...{ ["data-" + scope + "-writer"]: "", ["data-" + scope + "-model"]: agent?.model ?? "review" }}>
            {!multiple && agent ? <ProviderIcon provider={agent.provider} /> : <BookOpen aria-hidden />}
            <Truncate className="flex-1 text-left">{multiple ? writerSummary(multiple.choices) : text || "Choose model"}</Truncate>
            {effort && agent && <Truncate className="max-w-meter text-xs text-fg-muted" {...{ ["data-" + scope + "-effort"]: agent.effort }}>{effort}</Truncate>}
            {(warning || staleLevel) && <TriangleAlert aria-hidden className="text-warning" />}
            <ChevronDown aria-hidden />
          </Button>
        } />
        {children}
      </div>
      <PopoverContent ref={popup} size={compact ? "lg" : "picker"} align={inSettings || scope === "chat" ? "end" : "start"} side={opening ?? (compact ? "top" : "bottom")}
        alignOffset={compact ? ({ positioner }) => ((trigger.current?.parentElement?.clientWidth ?? positioner.width) - positioner.width) / 2 : 0}
        initialFocus={input} aria-label={multiple ? "Allowed writers" : "Choose model"} data-model-picker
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
            popup.current?.querySelector<HTMLButtonElement>('[data-use-recommended], [data-model-sources] [aria-pressed=true]')?.focus();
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
              {props.scope === "default" ? (
                <div className="flex shrink-0 items-center gap-2 px-1.5 py-1">
                  <Button variant="ghost" size="xs" className="grow" data-use-recommended aria-pressed={props.automatic}
                    onClick={() => { props.reset(); setOpening(undefined); }}>
                    <ProviderIcon provider={provider} />Use {providerName[provider]} recommendation
                    {props.automatic && <Check aria-hidden className="size-3.5 text-accent" />}
                  </Button>
                </div>
              ) : <div data-model-sources role="group" aria-label="Browse models" className="flex shrink-0 flex-wrap items-center gap-0.5 px-1.5 py-1">
                {(["favorites", "codex", "claudeAgent"] as const).map(key => (
                  <Button key={key} variant="ghost" size="xs" className="grow"
                    aria-label={key === "favorites" ? savedList : providerName[key]} aria-pressed={!custom && !searching && source === key}
                    {...{ ["data-" + scope + "-provider"]: key }} onClick={() => browse(key)}>
                    {key === "favorites" ? <>{!multiple && !compact && <Star aria-hidden />}{savedList}</> : <><ProviderIcon provider={key} />{providerName[key]}</>}
                  </Button>
                ))}
              </div>}
              <div className="mx-2 flex min-h-10 shrink-0 items-center gap-2 border-b border-border px-1 focus-within:border-accent">
                {custom ? <ProviderIcon provider={provider} /> : <Search className="size-4 shrink-0 text-fg-muted" aria-hidden />}
                <input ref={input} className="h-7 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-fg-muted" value={value} spellCheck={false} autoComplete="off" data-model-search
                  aria-label={custom ? "Custom model ID" : "Search models"} placeholder={custom ? "Enter a " + providerName[provider] + " model ID" : locked ? "Search " + providerName[locked] + " models…" : "Search all models…"}
                  aria-description={custom && validId ? "Enter uses the exact ID as typed." : searching && rows[0]
                    ? "Enter chooses " + providerName[rows[0].provider] + " " + rows[0].label + "." : undefined}
                  onChange={e => custom ? setCustomId(e.target.value) : setQuery(e.target.value)}
                  onKeyDown={e => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.key !== "Enter") return;
                    e.preventDefault();
                    if (custom) {
                      if (validId) select({ provider, model: typed });
                    } else if (!typed && !multiple) {
                      setOpening(undefined);
                    } else if (rows[0]) select(rows[0]);
                  }} />
                <div className="size-6 shrink-0">
                  {value && <Button variant="ghost" size="icon-xs" aria-label="Clear" onClick={() => { if (custom) setCustomId(""); else setQuery(""); input.current?.focus(); }}><X /></Button>}
                </div>
              </div>
              {(props.scope === "text" || props.scope === "orchestrator") && !custom && !searching && (
                <div className="shrink-0 border-b border-border px-1.5 py-1">
                  <Button variant="ghost" size="choice" data-follow-review aria-pressed={!agent}
                    onClick={() => { props.choose(null); setOpening(undefined); }}>
                    <span className="grid gap-0.5">
                      <span className="flex items-center gap-1.5">
                        <BookOpen aria-hidden /> {scope === "orchestrator" ? "Follow writer" : "Follow review"}
                        {!agent && <Check aria-hidden className="size-3.5 text-accent" />}
                      </span>
                      <span className="text-xs font-normal text-fg-muted">{scope === "orchestrator" ? "Use the review writer’s model and reasoning." : "Use the default model from the writer’s provider."}</span>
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
                ) : searching ? <span role="status" className="font-medium text-fg">{locked ? providerName[locked] : "All providers"} · {rows.length} {rows.length === 1 ? "match" : "matches"}</span>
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
                      aria-description={multiple ? draft.filter(item => sameModel(item, row)).map(item => effortLabel(item.effort)).join(", ") || "No levels allowed" : undefined}
                      aria-label={providerName[row.provider] + " · " + row.label + " · " + row.model} onClick={() => select(row)}>
                      <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-1.5">
                        <span className="flex min-w-0 items-center gap-1.5 font-normal wrap-anywhere">
                          {row.label}
                          {(multiple ? draft.some(item => sameModel(item, row)) : row.selected) && <Check aria-hidden className="size-3.5 text-accent" />}
                        </span>
                        <span className="flex flex-wrap items-center gap-x-1.5 text-xs font-normal text-fg-muted">
                          {!locked && (searching || source === "favorites") && <span>{providerName[row.provider]}</span>}
                          {multiple && source === "favorites" && !searching &&
                            <span className="wrap-anywhere">{draft.filter(item => sameModel(item, row)).map(item => effortLabel(item.effort)).join(", ")}</span>}
                          {row.detail === "Unlisted" ? <span className="text-warning">Unlisted</span>
                            : multiple && source === "favorites" && !searching ? null
                            : row.provider === agent?.provider && row.model === selection?.suggestion?.id
                            ? <span className="text-accent">Suggested</span>
                            : row.detail === "Default" && (locked || saved?.settings[modelDefaultKey[row.provider]])
                            ? "Recommended" : row.detail}
                        </span>
                      </span>
                      {!searching && index < 9 &&
                        <span aria-hidden className="text-fg-muted group-focus-visible/button:hidden"><Kbd>{modelShortcut(index)}</Kbd></span>}
                      <span aria-hidden className={cn("hidden shrink-0 group-focus-visible/button:flex",
                        searching && index === 0 && "group-has-[[data-model-search]:focus]/picker:flex")}><Kbd>Enter</Kbd></span>
                      {!multiple && saved && <span aria-hidden className="w-6 shrink-0" />}
                    </Button>
                    {!multiple && saved && (
                      <div className="absolute right-1 flex">
                        <Button variant="ghost" size="icon-xs" aria-label={(row.favorite ? "Remove from favourites, " : "Add to favourites, ") + row.label}
                          disabled={!row.favorite && favorites.length >= 100} data-model-favorite={row.model} onClick={() => favorite(row)}>
                          <Star aria-hidden className={row.favorite ? "fill-current text-accent" : "text-fg-muted opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"} />
                        </Button>
                      </div>
                    )}
                  </div>
                )) : <p role="status" className="px-2 py-3 text-center text-xs text-fg-muted">{multiple ? (typed ? "No matching models." : "Choose a provider and tick the reasoning levels to allow.") : typed ? "Check the spelling or use a custom " + providerName[provider] + " ID." : "Star a model to keep it here."}</p>}
              </div>
            </div>
            {multiple ? <AllowedLevels model={agent} label={text} levels={levels} checking={checking}
              draft={draft} change={setDraft} back={() => input.current?.focus()} /> :
            <ReasoningColumn model={text} writer={scope === "plan" || scope === "review"} provider={agent?.provider} unlisted={warning} value={agent?.effort} levels={levels} checking={checking}
              defaultLabel={locked || (agent && saved?.settings[modelDefaultKey[agent.provider]]) ? "Recommended" : "Default"}
              choose={id => { if (agent) commit(agent, id); }} back={() => input.current?.focus()} />}
          </div>
          <div className="flex shrink-0 items-center gap-1 border-t border-border p-1.5">
            {multiple ? <Button variant="ghost" size="xs" data-use-writer
              onClick={() => { multiple.choose(null); setOpening(undefined); }}>
              <BookOpen aria-hidden />Use review writer only
            </Button> : <Button variant="ghost" size="xs" data-model-custom onClick={() => {
              setCustomId(custom ? null : typed || (provider === agent?.provider ? agent.model : ""));
              input.current?.focus();
            }}>{custom ? <><ArrowLeft aria-hidden />Back to models</> : <><Plus aria-hidden />Custom {providerName[provider]} ID</>}</Button>}
            {read && <Button variant={problem && !checking ? "outline" : "ghost"} size="xs" className="ml-auto" aria-disabled={checking}
              aria-label={problem && !checking ? "Retry model refresh" : "Refresh available models"} onClick={() => void refresh?.()} data-check-models>
              <RefreshCw aria-hidden className={checking ? "motion-safe:animate-spin" : ""} />{problem && !checking ? "Retry" : "Refresh"}
            </Button>}
            {multiple ? <Button variant="accent" size="xs" disabled={!draft.length} data-model-done
              onClick={() => { multiple.choose([...draft]); setOpening(undefined); }}>Save · {draft.length}</Button>
              : <Button variant="ghost" size="xs" onClick={() => setOpening(undefined)} data-model-done>Done</Button>}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
