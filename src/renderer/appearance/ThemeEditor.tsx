import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { MAX_THEME_CSS, type AppSettings } from "../../core/prefs";
import { nativeThemeSource } from "../../core/appearance/themeChoice";
import { themeShortcut } from "../navigation/keys";
import { themeCssLoadsRemoteFiles } from "./themeCssValues";
import { currentAppearance } from "./applyReviewTheme";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { createVividThemeColors, getDefaultThemeColors, themeColorToHex } from "../../core/appearance/t3/themeColors";
import { getThemeColorsForAppearance, type ThemeAppearance, type ThemeColorRole, type ThemeDefinition } from "../../core/appearance/t3/themePalettes";
import { ThemePreview } from "./ThemePreview";
import { createTheme } from "./library";
import { useUnsaved } from "../closing";

const fields = [
  ["canvas", "Canvas"], ["accent", "Accent"], ["sidebar", "Sidebar"], ["surface", "Cards"],
  ["text", "Text"], ["textMuted", "Muted text"], ["border", "Border"], ["focus", "Focus ring"],
  ["surfaceOverlay", "Overlays"], ["accentSurface", "Muted surface"], ["input", "Strong border"],
  ["accentForeground", "Accent text"], ["warningForeground", "Warning"], ["errorForeground", "Error"],
] as const satisfies readonly (readonly [ThemeColorRole, string])[];

function ColourField({ name, role, value, change }: {
  name: string; role: ThemeColorRole; value: string; change: (value: string) => void;
}) {
  const hex = themeColorToHex(value)!.slice(0, 7);
  const [text, setText] = useState<string | null>(null);
  return <div className="flex min-w-0 items-center gap-2 py-0.5">
    <label className="flex min-w-0 flex-1 items-center gap-2">
      <input type="color" aria-label={name} value={hex} data-theme-color={role} onChange={e => change(e.target.value)} />
      {name}
    </label>
    <input aria-label={name + " hex"} data-theme-hex={role} className="rounded-sm px-1 py-0.5 font-mono text-xs"
      spellCheck={false} maxLength={7} value={text ?? hex} onFocus={e => e.currentTarget.select()}
      onChange={e => {
        const next = e.target.value;
        setText(next);
        if (/^#?[a-f\d]{6}$/i.test(next)) change("#" + next.replace(/^#/, ""));
      }}
      onBlur={() => setText(null)} />
  </div>;
}

/** An emptied stylesheet is saved as none. Every edit copies the theme, so the keys keep their order. */
const written = (theme: ThemeDefinition) => JSON.stringify({ ...theme, css: theme.css || undefined });
/**
 * Whether closing the editor would lose something the user made. A saved theme is compared with what is saved. A new one
 * is compared with what Create theme starts from, so a copy of another theme counts from the start and an untouched
 * blank never does.
 */
export const unsavedTheme = (draft: ThemeDefinition, initial: ThemeDefinition, blank: ThemeDefinition): boolean =>
  written(draft) !== written(initial.id ? initial : blank);

export function ThemeEditor({ settings, initial, saved, close, save }: {
  settings: AppSettings; initial: ThemeDefinition; saved: readonly ThemeDefinition[]; close: () => void; save: (theme: ThemeDefinition) => void;
}) {
  const [panel, setPanel] = useState<"palette" | "css">("palette");
  const [draft, setDraft] = useState(initial);
  const [blank] = useState(() => createTheme(settings));
  useUnsaved(unsavedTheme(draft, initial, blank));
  const [mode, setMode] = useState<ThemeAppearance>(() => {
    const active = currentAppearance(nativeThemeSource(settings));
    return getThemeColorsForAppearance(initial, active) ? active : initial.appearance;
  });
  const colors = getThemeColorsForAppearance(draft, mode)!;
  const update = (next: typeof colors) => setDraft(mode === draft.appearance
    ? { ...draft, colors: next } : { ...draft, variants: { [mode]: next } });
  const duplicate = saved.some(t => t.id !== draft.id && t.label.toLowerCase() === draft.label.trim().toLowerCase());
  const other = mode === "light" ? "dark" : "light";
  function addAppearance() {
    setDraft({ ...draft, variants: { [other]: getDefaultThemeColors(other) } });
    setMode(other);
  }
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent size="form" aria-describedby={undefined} data-theme-editor>
      <DialogHeader heading={initial.id ? "Edit theme" : "Create theme"} />
      <DialogBody>
        <label className="grid gap-1 font-medium">Theme name
          <Input value={draft.label} maxLength={48} onChange={e => setDraft({ ...draft, label: e.target.value })} />
        </label>
        {duplicate && <p role="alert" className="text-danger">A saved theme already has this name.</p>}
        <Segmented aria-label="Theme editor" itemData="editor-panel" fit value={panel} onValueChange={setPanel}
          options={[{ value: "palette", label: "Colours" }, { value: "css", label: "Custom CSS" }]} />
        {panel === "css" ? <div className="grid gap-2">
          <p className="text-sm text-fg-muted">CSS applies when this theme is active. Use .dark for dark mode or :root:not(.dark) for light mode.</p>
          <Textarea aria-label="Custom CSS" data-theme-css spellCheck={false} maxLength={MAX_THEME_CSS}
            placeholder={":root {\n  --radius-md: 8px;\n}"} value={draft.css ?? ""} onChange={e => setDraft({ ...draft, css: e.target.value })} />
          {themeCssLoadsRemoteFiles(draft.css ?? "") && <p role="alert" className="text-warning">External resources will be blocked.</p>}
          <p className="text-sm text-fg-muted">Press {themeShortcut} to reopen Appearance with custom CSS paused.</p>
        </div> : <>
          <div className="flex items-center gap-4">
            <div className="theme-editor-preview"><ThemePreview theme={draft} mode={mode} /></div>
            <div className="grid min-w-0 gap-2">
              {getThemeColorsForAppearance(draft, other) ? <Segmented aria-label="Edit appearance" itemData="edit-mode" fit value={mode} onValueChange={setMode}
                options={[{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }]} />
                : <div className="flex items-center gap-2">
                  <span className="font-medium">{mode === "dark" ? "Dark" : "Light"} theme</span>
                  <Button size="xs" onClick={addAppearance}>Add {other} mode</Button>
                </div>}
              <p className="text-xs text-fg-muted">The preview adjusts text and controls for contrast.</p>
              <div><Button size="xs" onClick={() => update(createVividThemeColors(mode, colors.canvas, colors.accent))}>Generate from canvas and accent</Button></div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-x-5 gap-y-1">
            {fields.map(([role, name]) =>
              <ColourField key={role} name={name} role={role} value={colors[role]} change={hex => update({ ...colors, [role]: hex })} />)}
          </div>
        </>}
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" onClick={close}>Cancel</Button>
        <Button variant="accent" disabled={duplicate || !draft.label.trim()} onClick={() => save({ ...draft, label: draft.label.trim() })}>Save theme</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
