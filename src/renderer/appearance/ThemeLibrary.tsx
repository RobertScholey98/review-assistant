import { useRef, useState } from "react";
import { Check, Copy, Download, Moon, MoreHorizontal, Pencil, Plus, RotateCcw, Sun, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Truncate } from "@/components/ui/truncate";
import { Hint } from "@/components/ui/tooltip";
import type { AppSettings } from "../../core/prefs";
import { getThemeColorsForAppearance, type ThemeAppearance, type ThemeDefinition } from "../../core/appearance/t3/themePalettes";
import { savedId, savedThemes, selectedPair } from "../../core/appearance/themeChoice";
import { assign, copyPalette, createTheme, library, modes, removeTheme, uniqueTheme, type Palette } from "./library";
import { readThemeFile, themeJson } from "./themeSettings";
import { useUnsaved } from "../closing";
import { ThemeEditor } from "./ThemeEditor";
import { ThemePreview } from "./ThemePreview";
import "./themes.css";

function download(theme: ThemeDefinition) {
  const link = document.createElement("a");
  link.download = theme.id + ".json";
  link.href = URL.createObjectURL(new Blob([themeJson(theme)], { type: "application/json" }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function Actions({ palette, edit, duplicate, remove }: {
  palette: Palette; edit: () => void; duplicate: () => void; remove: () => void;
}) {
  const [open, setOpen] = useState(false);
  const act = (action: () => void) => () => { setOpen(false); action(); };
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger render={<Button variant="ghost" size="icon-xs" aria-label={palette.label + " options"}><MoreHorizontal /></Button>} />
    <PopoverContent size="sm" align="end" aria-label={palette.label + " options"}>
      <div className="grid gap-1">
        {palette.saved && <Button variant="ghost" size="choice" onClick={act(edit)}><Pencil />Edit</Button>}
        <Button variant="ghost" size="choice" onClick={act(duplicate)}><Copy />Duplicate</Button>
        <Button variant="ghost" size="choice" onClick={act(() => download(palette.saved ? palette.theme! :
          uniqueTheme(copyPalette(palette, palette.label + " copy"), [])))}><Download />Export JSON</Button>
        {palette.saved && <Button variant="ghost" size="choice" onClick={act(remove)}><Trash2 />Delete</Button>}
      </div>
    </PopoverContent>
  </Popover>;
}

export function ThemeLibrary({ settings, save }: { settings: AppSettings; save: (patch: Partial<AppSettings>) => void }) {
  const [editor, setEditor] = useState<ThemeDefinition | null>(null);
  const [pending, setPending] = useState<ThemeDefinition | null>(null);
  const [remove, setRemove] = useState<ThemeDefinition | null>(null);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  // A theme file that was chosen and is not in the library yet.
  useUnsaved(pending !== null || reading);
  const themes = library(settings);
  const saved = savedThemes(settings);
  const pair = selectedPair(settings);
  const selectPalette = (p: Palette, mode?: ThemeAppearance) => {
    setError("");
    save({ themePair: assign(pair, p, mode) });
  };
  function store(next: ThemeDefinition, editing: boolean) {
    const theme = editing ? next : uniqueTheme(next, saved);
    const updated = editing ? saved.map(t => t.id === theme.id ? theme : t) : [...saved, theme];
    const palette = { id: savedId(theme), theme, label: theme.label, saved: true };
    save({ savedThemes: updated, customTheme: null, palette: "review", themePair: editing ? pair : assign(pair, palette) });
    setError("");
    setEditor(null);
  }
  async function importFile(file: File) {
    setReading(true);
    try {
      const theme = await readThemeFile(file, true);
      if (theme.css?.trim()) setPending(theme);
      else store(theme, false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not read theme.");
    } finally {
      setReading(false);
    }
  }
  return <div className="grid min-w-0 gap-3 pt-2" data-theme-library inert={reading} aria-busy={reading}>
    <div className="flex flex-wrap items-center gap-2">
      <Button onClick={() => setEditor(createTheme(settings))} data-theme-create><Plus />Create theme</Button>
      <Button onClick={() => input.current?.click()} data-theme-import><Upload />Import theme</Button>
      <input ref={input} type="file" accept=".json,.jsonc,application/json" hidden aria-label="Theme file" data-theme-file
        onChange={e => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file) void importFile(file);
        }} />
      <span className="flex-1" />
      <Button variant="ghost" onClick={() => selectPalette(themes[0]!)} data-theme-reset><RotateCcw />Reset colours</Button>
    </div>
    {error && <p role="alert" className="text-sm text-danger" data-theme-failure>{error}</p>}
    <div className="theme-gallery">
      {themes.map(p => {
        const available = modes.filter(mode => !p.theme || getThemeColorsForAppearance(p.theme, mode));
        return <div key={p.id} data-theme-card={p.id} data-selected={modes.some(mode => pair[mode] === p.id) || undefined}>
          <div className="flex">
            {available.map(mode => {
              const selected = pair[mode] === p.id;
              const Icon = mode === "dark" ? Moon : Sun;
              const label = "Use " + p.label + " in " + mode + " mode";
              return <Hint key={mode} side="bottom" label={label}>
                <button type="button" data-theme-mode={mode} aria-label={label} aria-pressed={selected} onClick={() => selectPalette(p, mode)}>
                  <ThemePreview theme={p.theme} mode={mode} />
                  <span className="flex items-center justify-center gap-1 py-1 text-xs">
                    <Icon aria-hidden className="size-3" />{mode === "dark" ? "Dark" : "Light"}
                    {selected && <Check aria-hidden className="size-3" />}
                  </span>
                </button>
              </Hint>;
            })}
          </div>
          <div className="flex items-center gap-1 border-t border-border px-1">
            <Hint side="bottom" label={"Use " + p.label + (available.length === 2 ? " for both modes" : "")}>
              <button type="button" data-palette={p.id} className="min-w-0 flex-1 rounded-sm px-1 py-1.5 text-left text-sm font-medium hover:text-accent"
                onClick={() => selectPalette(p)}><Truncate>{p.label}</Truncate></button>
            </Hint>
            <Actions palette={p} edit={() => setEditor(p.theme)} remove={() => setRemove(p.theme)}
              duplicate={() => setEditor(copyPalette(p, p.label.slice(0, 43) + " copy"))} />
          </div>
        </div>;
      })}
    </div>
    {editor && <ThemeEditor settings={settings} initial={editor} saved={saved} close={() => setEditor(null)} save={theme => store(theme, !!editor.id)} />}
    {pending && <Dialog open onOpenChange={open => { if (!open) setPending(null); }}>
      <DialogContent size="confirm" aria-describedby={undefined}>
        <DialogHeader heading="Include custom CSS?" />
        <DialogBody>“{pending.label}” includes custom CSS that can change or hide parts of revdoc. Only include it if you trust the file.</DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setPending(null)}>Cancel</Button>
          <Button onClick={() => { store({ ...pending, css: undefined }, false); setPending(null); }}>Colours only</Button>
          <Button variant="accent" onClick={() => { store(pending, false); setPending(null); }}>Include CSS</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>}
    {remove && <Dialog open onOpenChange={open => { if (!open) setRemove(null); }}>
      <DialogContent size="confirm" aria-describedby={undefined}>
        <DialogHeader heading={"Delete “" + remove.label + "”?"} />
        <DialogBody>Any mode using this theme will return to revdoc colours.</DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setRemove(null)}>Cancel</Button>
          <Button variant="destructive" onClick={() => { save(removeTheme(settings, remove)); setRemove(null); }}>Delete theme</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>}
  </div>;
}
