import { Remembered } from "./document/Preferences";
import { arrowFocus } from "./arrowFocus";
import { ArrowUpRight, Bell, BookOpen, Bot, ChevronRight, FolderOpen, Keyboard, Palette, RefreshCw, RotateCcw, Search, Upload, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { ScrollPane } from "@/components/ui/scroll-pane";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { openFolderPath, type AppAbout, type Openable } from "../core/about";
import type { AppUpdateState } from "../core/appUpdate";
import type { AppSettings, NotifyChoice, PaletteChoice, UiPrefs, UiPrefsPatch } from "../core/prefs";
import { textAgent } from "../core/verification/drafts";
import { ModelPicker } from "./planning/ModelPicker";
import type { ReadModels } from "./planning/modelCatalog";
import { onlyAppearance, ThemeFileError } from "./appearance/reviewTheme";
import { chosenTheme, paletteNames, readThemeFile } from "./appearance/themeChoice";
import { askShortcut, backShortcut, confirmShortcut, importShortcut, noteShortcut, previousPaneShortcut, settingsShortcut, sidebarShortcut } from "./navigation/keys";
import { useNow } from "./time";
import { updateMove, updateStatus } from "./Update";

type PageId = "reading" | "general" | "appearance" | "agent" | "files" | "updates" | "shortcuts";

const RELEASES = "https://github.com/RobertScholey98/review-assistant/releases";

/** Where updating stands, and the user's three moves on it, which the sidebar's update button makes too. */
type Updates = { readonly state: AppUpdateState | null; readonly now: number; readonly onCheck: () => void; readonly onDownload: () => void; readonly onInstall: () => void };

/** A setting: what it is, what it does, and its control at the row's end. */
type Row = { readonly id: string; readonly title: string; readonly description: string; readonly control?: ReactNode; readonly detail?: ReactNode };
type Page = { readonly id: PageId; readonly label: string; readonly icon: LucideIcon; readonly heading: string; readonly rows: readonly Row[] };

const NOTIFY: Record<NotifyChoice, string> = { off: "Off", silent: "Notifications", sound: "Notifications with sound" };

/** The app's shortcuts, as each control's hint names them. */
const SHORTCUTS: readonly { readonly keys: string; readonly title: string; readonly description: string }[] = [
  { keys: settingsShortcut, title: "Settings", description: "Open these settings." },
  { keys: sidebarShortcut, title: "Toggle the sidebar", description: "Hide or show the sidebar." },
  { keys: "A", title: "Approve and next", description: "Approve the item on the page and go to the next you haven't reviewed." },
  { keys: "J  K", title: "Next and previous", description: "Move through the review's items, by its reading order when In order is on." },
  { keys: "N", title: "Next unreviewed", description: "Go to the next item that isn't approved, has no thread and has no comment still to approve." },
  { keys: backShortcut, title: "Back", description: "Go back to the page you were on, such as the Comments page after a comment it opened." },
  { keys: "C", title: "Comment", description: "Comment on the words you selected, or put the caret in the Comments box at the foot of the item or the overview." },
  { keys: confirmShortcut, title: "Send", description: "Request the change in a comment, send your words to a dive, or start a new review." },
  { keys: askShortcut, title: "Ask", description: "Ask in a comment, and a T3 thread of the comment's own answers there." },
  { keys: "B", title: "Before and after", description: "Flip the screenshot in the panel between its two sides." },
  { keys: "[  ]", title: "Step the panel", description: "Move through the item's screenshots, or its files' diffs." },
  { keys: "Esc", title: "Close the panel", description: "Close the screenshot and diff panel, or a dialog." },
];

const PRIVATE_SHORTCUTS: typeof SHORTCUTS = [
  { keys: "?", title: "Keyboard shortcuts", description: "Show the keys for the current workspace." },
  { keys: settingsShortcut, title: "Settings", description: "Open these settings." },
  { keys: sidebarShortcut, title: "Toggle the sidebar", description: "Hide or show the review guide." },
  { keys: "F6  " + previousPaneShortcut, title: "Switch panes", description: "Move focus to the next or previous pane." },
  { keys: "A", title: "Approve and next", description: "Approve from the document and move to the next unreviewed item." },
  { keys: "J  K", title: "Next and previous", description: "Move through the review, stopping at chapter checkpoints." },
  { keys: "N", title: "Next unreviewed", description: "Jump to the next item that still needs a decision." },
  { keys: backShortcut, title: "Back", description: "Return to your previous place in the review." },
  { keys: "C", title: "Comment", description: "Start a conversation about the selection or the open item." },
  { keys: "D", title: "Learn", description: "Explain the selected passage." },
  { keys: noteShortcut, title: "Private note", description: "Attach a note to the selected passage or code." },
  { keys: importShortcut, title: "Follow an import", description: "Find an imported JavaScript or TypeScript definition from the code pane." },
  { keys: confirmShortcut, title: "Send", description: "Submit a question or add a change to the pending batch." },
  { keys: askShortcut, title: "Ask read-only", description: "Send a question without granting access to edit files." },
  ...SHORTCUTS.slice(9),
];

function folderButton(folder: Openable, label = "Open") {
  return (
    <Button nativeButton={false} render={<a href={openFolderPath(folder)} target="_blank" rel="noreferrer" />} data-open-folder={folder}>
      <FolderOpen data-icon="inline-start" aria-hidden />
      {label}
    </Button>
  );
}

const path = (p: string) => (
  <p className="pt-1 font-mono text-xs break-all text-fg-muted" data-path>
    {p}
  </p>
);

/** Picks a theme file. The input is emptied each time, so the same file can be picked again once it is fixed. */
function ImportTheme({ onFile }: { onFile: (file: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        hidden
        aria-label="Theme file"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file !== undefined) onFile(file);
        }}
        data-theme-file
      />
      <Button onClick={() => input.current?.click()} data-theme-import>
        <Upload data-icon="inline-start" aria-hidden />
        Import
      </Button>
    </>
  );
}

/** The last theme import: why it failed, or null, and the two moves on it. */
type Theming = { readonly failure: string | null; readonly onFile: (file: File) => void; readonly onReset: () => void };

function pages(prefs: UiPrefs, save: (patch: UiPrefsPatch) => void, about: AppAbout | null, onSkill: () => void, skillNote: string | null, updates: Updates, theming: Theming, readModels?: ReadModels): readonly Page[] {
  const s = prefs.settings;
  const setting = <K extends keyof AppSettings>(name: K, value: AppSettings[K]) => save({ settings: { [name]: value } });
  const move = updateMove(updates.state);
  const theme = chosenTheme(s);
  const only = theme === null ? null : onlyAppearance(theme);
  const palettes = paletteNames(s.customTheme);
  const notifications = about?.privateRuntime ? "Session notifications" : "Thread notifications";
  return [
    {
      id: "general",
      label: "Notifications",
      icon: Bell,
      heading: "Notifications",
      rows: [
        {
          id: "notifications",
          title: notifications,
          description: about?.privateRuntime
            ? "Get an alert if a session fails to start while the app is in the background."
            : "Get an alert if a thread fails to start while the app is in the background.",
          control: (
            <Select value={s.notifications} onValueChange={(v) => v !== null && setting("notifications", v as NotifyChoice)} items={NOTIFY}>
              <SelectTrigger aria-label={notifications} data-setting-control="notifications">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                {(Object.keys(NOTIFY) as NotifyChoice[]).map((k) => (
                  <SelectItem key={k} value={k}>
                    {NOTIFY[k]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ),
        },
      ],
    },
    {
      id: "appearance",
      label: "Appearance",
      icon: Palette,
      heading: "Appearance",
      rows: [
        {
          id: "theme",
          title: "Theme",
          description: only === null ? "System follows your device’s appearance." : `${theme?.label} is ${only} only, so the app stays ${only}. Your choice here holds again with other colours.`,
          control: (
            <Segmented
              aria-label="Theme"
              fit
              itemData="theme"
              value={s.theme}
              onValueChange={(v) => setting("theme", v)}
              options={[
                { value: "system", label: "System" },
                { value: "light", label: "Light" },
                { value: "dark", label: "Dark" },
              ]}
            />
          ),
        },
        {
          id: "textSize",
          title: "Text size",
          description: "Enlarge the review, code and controls.",
          control: (
            <Segmented
              aria-label="Text size"
              fit
              itemData="textSize"
              value={s.textSize ?? "standard"}
              onValueChange={(v) => setting("textSize", v)}
              options={[
                { value: "standard", label: "100%" },
                { value: "medium", label: "110%" },
                { value: "large", label: "125%" },
              ]}
            />
          ),
        },
        {
          id: "palette",
          title: "Colours",
          description: "Choose an app colour palette.",
          control: (
            <Select value={theme === null ? "review" : s.palette} onValueChange={(v) => v !== null && setting("palette", v as PaletteChoice)} items={palettes}>
              <SelectTrigger aria-label="Colours" data-setting-control="palette">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                {Object.entries(palettes).map(([id, name]) => (
                  <SelectItem key={id} value={id} data-palette={id}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ),
        },
        {
          id: "themeImport",
          title: "T3 Code theme file",
          description: "Only colours are imported from JSON. This replaces the previous import.",
          detail: theming.failure !== null && (
            <p role="alert" className="pt-1 text-sm text-danger" data-theme-failure>
              {theming.failure}
            </p>
          ),
          control: (
            <>
              {(s.palette !== "review" || s.customTheme !== null) && (
                <Button onClick={theming.onReset} data-theme-reset>
                  <RotateCcw data-icon="inline-start" aria-hidden />
                  Reset colours
                </Button>
              )}
              <ImportTheme onFile={theming.onFile} />
            </>
          ),
        },
        {
          id: "diffLayout",
          title: "Starting diff layout",
          description: "Each review remembers its layout. Line links always open the full file.",
          control: (
            <Segmented
              aria-label="Diff layout"
              fit="content"
              itemData="diff-layout"
              value={prefs.diff.layout}
              onValueChange={(layout) => save({ diff: { ...prefs.diff, layout } })}
              options={[
                { value: "file", label: "Full file" },
                { value: "unified", label: "Diff" },
                { value: "split", label: "Side by side" },
              ]}
            />
          ),
        },
      ],
    },
    {
      id: "reading", label: "Reading", icon: BookOpen, heading: "Reading",
      rows: [
        { id: "coverageSection", title: "Tests and coverage", description: "Show a collapsed section for cited tests and suggested cases in review items. Verification still runs independently.",
          control: <Switch aria-label="Show tests and coverage" checked={s.coverageSection !== false} onCheckedChange={on => setting("coverageSection", on)} data-setting-control="coverageSection" /> },
        { id: "furtherLearning", title: "Further learning", description: "Offer optional questions at the end of an item. Learn is always available on selected text.",
          control: <Switch aria-label="Show further learning" checked={s.furtherLearning !== false} onCheckedChange={on => setting("furtherLearning", on)} data-setting-control="furtherLearning" /> },
        { id: "insights", title: "What Review Assistant remembers", description: "Writing preferences apply across projects. Project knowledge stays with the original project. Only entries you save are included.",
          detail: <Remembered entries={s.insights ?? []} update={entries => setting("insights", entries)} /> },
      ],
    },
    {
      id: "agent",
      label: about?.privateRuntime ? "Agents" : "Agent",
      icon: Bot,
      heading: about?.privateRuntime ? "Agents" : "The /use-review skill",
      rows: [
        ...(about?.privateRuntime ? [{
          id: "textProvider",
          title: "Short writing tasks",
          description: "Model and reasoning for read-only tasks in Learn, feedback and Finish drafts.",
          control: (
            <div className="grid w-popover-sm max-w-full grid-cols-1 gap-1">
              <ModelPicker scope="text" read={readModels}
                agent={s.textProvider && s.textProvider !== "review" ? textAgent(s.textProvider) : null}
                choose={choice => setting("textProvider", choice ?? "review")} />
            </div>
          ),
        }] : []),
        ...(about?.skill === null
          ? [
              {
                id: "skill",
                title: "Agent skill",
                description: "This app runs on another home, so it leaves your skills alone. Run npm run install-skill in the checkout to install the skill yourself.",
              },
            ]
          : [
              {
                id: "skillUpdate",
                title: "Keep the skill up to date",
                description: "Copy the skill this version ships with to Claude's skills each time the app starts, so agents drive it the way this version expects. A copy you changed is backed up first.",
                control: <Switch aria-label="Keep the skill up to date" checked={s.skillUpdate} onCheckedChange={(on) => setting("skillUpdate", on)} data-setting-control="skillUpdate" />,
              },
              {
                id: "skillInstall",
                title: "Installed skill",
                description: skillNote ?? "Where agents load /use-review from.",
                detail: about?.skill ? path(about.skill.target) : null,
                control: (
                  <>
                    <Button onClick={onSkill} data-skill-install>
                      <RefreshCw data-icon="inline-start" aria-hidden />
                      Reinstall
                    </Button>
                    {folderButton("skill")}
                  </>
                ),
              },
            ]),
      ],
    },
    {
      id: "files",
      label: "App files",
      icon: FolderOpen,
      heading: "App files",
      rows: [
        {
          id: "home",
          title: "App data",
          description: "The reviews, their screenshots and the server's log.",
          detail: about === null ? null : path(about.home),
          control: folderButton("home"),
        },
        {
          id: "cli",
          title: "The review command",
          description: "What an agent runs to read and write a review. A thread's first message names it for an agent without it on PATH.",
          detail: about === null ? null : path(about.cli),
        },
      ],
    },
    {
      id: "updates",
      label: "Updates",
      icon: RefreshCw,
      heading: "Updates",
      rows: [
        {
          id: "version",
          title: about === null ? "Review Assistant" : `Review Assistant ${about.version}`,
          description: updateStatus(updates.state, updates.now),
          control:
            move === null ? undefined : (
              <Button
                variant={move === "check" ? "outline" : "accent"}
                onClick={move === "check" ? updates.onCheck : move === "download" ? updates.onDownload : updates.onInstall}
                data-update-action={move}
              >
                {move === "check" ? "Check for updates" : move === "download" ? "Download" : "Restart to update"}
              </Button>
            ),
        },
        {
          id: "autoUpdate",
          title: "Download updates automatically",
          description: "Download a new version in the background as soon as the app finds one. Off, it still checks, and only tells you when one is out.",
          control: <Switch aria-label="Download updates automatically" checked={s.autoUpdate} onCheckedChange={(on) => setting("autoUpdate", on)} data-setting-control="autoUpdate" />,
        },
        {
          id: "releases",
          title: "Release notes",
          description: "What changed in each version, on GitHub.",
          control: (
            <Button nativeButton={false} render={<a href={RELEASES} target="_blank" rel="noreferrer" />} data-releases>
              Open
              <ArrowUpRight data-icon="inline-end" aria-hidden />
            </Button>
          ),
        },
      ],
    },
    {
      id: "shortcuts",
      label: "Shortcuts",
      icon: Keyboard,
      heading: "Keyboard shortcuts",
      rows: (about?.privateRuntime ? PRIVATE_SHORTCUTS : SHORTCUTS).map((k) => ({ id: `key-${k.title}`, title: k.title, description: k.description, control: <Kbd>{k.keys}</Kbd> })),
    },
  ];
}

function SettingRow({ row }: { row: Row }) {
  return (
    <div className="group/setting flex min-w-0 flex-wrap items-center has-[[data-text-model]]:items-end gap-x-5 gap-y-2 border-b border-border py-3 last:border-b-0" data-setting={row.id}>
      <div className="grid min-w-path flex-1 gap-0.5 wrap-anywhere">
        <span className="text-sm font-medium">{row.title}</span>
        <p className="text-sm text-fg-muted">{row.description}</p>
        {row.detail}
      </div>
      {row.control !== undefined && <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{row.control}</div>}
      {row.id === "textProvider" && (
        <div data-model-space className="hidden h-thumb basis-full group-has-[[data-text-model][aria-expanded=true]]/setting:block" />
      )}
    </div>
  );
}

/** Search the setting descriptions, never the contents of remembered entries or local paths. */
function matchingPages(all: readonly Page[], query: string) {
  const words = query.toLowerCase().split(/\s+/);
  return all.flatMap(page => {
    const rows = page.rows.filter(row => {
      const text = [page.label, page.heading, row.title, row.description].join(" ").toLowerCase();
      return words.every(word => text.includes(word));
    });
    return rows.length ? [{ ...page, rows }] : [];
  });
}

export function SettingsDialog({
  open,
  readModels,
  onOpenChange,
  prefs,
  save,
  about,
  onSkill,
  update,
  onCheck,
  onDownload,
  onInstall,
}: {
  open: boolean;
  readModels?: ReadModels;
  onOpenChange: (open: boolean) => void;
  prefs: UiPrefs;
  save: (patch: UiPrefsPatch) => void;
  about: AppAbout | null;
  /** Reinstalls the skill and resolves to a line saying what happened, or null when it failed and a notice said so. */
  onSkill: () => Promise<string | null>;
  update: AppUpdateState | null;
  onCheck: () => void;
  onDownload: () => void;
  onInstall: () => void;
}) {
  const [pageId, setPageId] = useState<PageId>("appearance");
  const [search, setSearch] = useState("");
  const query = search.trim();
  useEffect(() => { if (!open) setSearch(""); }, [open]);
  const [skillNote, setSkillNote] = useState<string | null>(null);
  const [themeFailure, setThemeFailure] = useState<string | null>(null);
  useEffect(() => { setThemeFailure(null); }, [open, pageId, prefs.settings.palette]);
  const importTheme = async (file: File) => {
    try {
      const customTheme = await readThemeFile(file);
      setThemeFailure(null);
      save({ settings: { palette: "custom", customTheme } });
    } catch (e) {
      if (!(e instanceof ThemeFileError)) throw e;
      setThemeFailure(e.message);
    }
  };
  // Back to Review Assistant's own colours, without the imported theme. Light or dark stays as the user chose it.
  const resetTheme = () => {
    setThemeFailure(null);
    save({ settings: { palette: "review", customTheme: null } });
  };
  const now = useNow();
  const all = pages(prefs, save, about, () => void onSkill().then((note) => note !== null && setSkillNote(note)), skillNote, { state: update, now, onCheck, onDownload, onInstall }, { failure: themeFailure, onFile: (file) => void importTheme(file), onReset: resetTheme }, readModels);
  const page = all.find((p) => p.id === pageId) ?? all[0]!;
  const sections = query ? matchingPages(all, query) : [page];
  const matches = sections.reduce((count, section) => count + section.rows.length, 0);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined} className={about?.privateRuntime ? "min-h-dialog" : undefined} data-settings>
        <DialogHeader heading={<span className="flex items-center gap-2 text-base font-medium">
          <span className="text-fg-muted">Settings</span><ChevronRight aria-hidden className="size-3.5 text-fg-muted" />
          {query ? "Search results" : page.label}
        </span>} />
        <div className="flex min-h-0 flex-1">
          <nav className="flex shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border bg-canvas p-2" aria-label="Settings pages"
            onKeyDown={event => arrowFocus(event, "input, [data-settings-page]")}>
            <label className="relative mb-2 flex items-center">
              <Search aria-hidden className="pointer-events-none absolute left-2 size-3.5 text-fg-muted" />
              <Input type="search" aria-label="Search settings" placeholder="Search" className="pl-8" value={search}
                onChange={event => setSearch(event.target.value)}
                onKeyDown={event => {
                  if (event.key === "Escape" && search && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    event.stopPropagation();
                    setSearch("");
                  }
                }} />
            </label>
            {all.map((p) => (
              <button
                key={p.id}
                type="button"
                aria-current={!query && p.id === page.id ? "page" : undefined}
                onClick={() => { setSearch(""); setPageId(p.id); }}
                className="flex min-h-8 items-center gap-2 rounded-md px-2 text-left text-sm text-fg-muted outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-ring"
                data-settings-page={p.id}
              >
                <p.icon aria-hidden className="size-4 shrink-0" />
                {p.label}
              </button>
            ))}
          </nav>
          <ScrollPane key={query ? "search:" + query : page.id} inset={6} className="grid min-w-0 content-start gap-4 py-4 has-[[data-model-space]]:pt-3 has-[[data-text-model][aria-expanded=true]]:overflow-y-hidden" data-settings-body>
            {query && <p role="status" className="text-sm text-fg-muted">
              {matches ? `${matches} matching ${matches === 1 ? "setting" : "settings"}`
                : "No settings found. Try a different search."}
            </p>}
            {sections.map(section => (
              <section key={section.id} className="grid min-w-0" aria-label={section.heading}>
                {(query || section.heading !== page.label) &&
                  <h3 className="text-sm font-semibold">{section.heading}</h3>}
                {section.rows.map(row => <SettingRow key={row.id} row={row} />)}
              </section>
            ))}
          </ScrollPane>
        </div>
      </DialogContent>
    </Dialog>
  );
}
