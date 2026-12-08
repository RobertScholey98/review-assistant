import { ArrowUpRight, Bell, Bot, FolderOpen, GitBranch, Keyboard, Palette, RefreshCw, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { ScrollPane } from "@/components/ui/scroll-pane";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { openFolderPath, type AppAbout, type Openable } from "../core/about";
import type { AppUpdateState } from "../core/appUpdate";
import type { AppSettings, NotifyChoice, UiPrefs, UiPrefsPatch } from "../core/prefs";
import { useNow } from "./time";
import { updateMove, updateStatus } from "./Update";

type PageId = "general" | "appearance" | "threads" | "agent" | "files" | "updates" | "shortcuts";

const RELEASES = "https://github.com/RobertScholey98/review-assistant/releases";

/** Where updating stands, and the user's three moves on it, which the sidebar's update button makes too. */
type Updates = { readonly state: AppUpdateState | null; readonly now: number; readonly onCheck: () => void; readonly onDownload: () => void; readonly onInstall: () => void };

/** A setting: what it is, what it does, and its control at the row's end. */
type Row = { readonly id: string; readonly title: string; readonly description: string; readonly control?: ReactNode; readonly detail?: ReactNode };
type Page = { readonly id: PageId; readonly label: string; readonly icon: LucideIcon; readonly heading: string; readonly rows: readonly Row[] };

const NOTIFY: Record<NotifyChoice, string> = { off: "Off", silent: "Notifications", sound: "Notifications with sound" };

/** The app's shortcuts, as each control's hint names them. */
const SHORTCUTS: readonly { readonly keys: string; readonly title: string; readonly description: string }[] = [
  { keys: "Ctrl+,", title: "Settings", description: "Open these settings." },
  { keys: "Ctrl+B", title: "Toggle the sidebar", description: "Hide or show the sidebar." },
  { keys: "A", title: "Approve and next", description: "Approve the item on the page and go to the next you haven't reviewed." },
  { keys: "J  K", title: "Next and previous", description: "Move through the review's items, by its reading order when In order is on." },
  { keys: "N", title: "Next unreviewed", description: "Go to the next item that is neither approved nor in a thread." },
  { keys: "C", title: "Comment", description: "Comment on the words you selected, or put the caret in the Comments box at the foot of the item." },
  { keys: "Ctrl+Enter", title: "Send", description: "Request the change in a comment, start the thread about the whole review, or start a new review." },
  { keys: "B", title: "Before and after", description: "Flip the screenshot in the panel between its two sides." },
  { keys: "[  ]", title: "Step the panel", description: "Move through the item's screenshots, or its files' diffs." },
  { keys: "Esc", title: "Close the panel", description: "Close the screenshot and diff panel, or a dialog." },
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

function pages(prefs: UiPrefs, save: (patch: UiPrefsPatch) => void, about: AppAbout | null, onSkill: () => void, skillNote: string | null, updates: Updates): readonly Page[] {
  const s = prefs.settings;
  const setting = <K extends keyof AppSettings>(name: K, value: AppSettings[K]) => save({ settings: { [name]: value } });
  const move = updateMove(updates.state);
  return [
    {
      id: "general",
      label: "General",
      icon: Bell,
      heading: "Notifications",
      rows: [
        {
          id: "notifications",
          title: "Thread notifications",
          description: "A system alert when a thread couldn't start, while the app is in the background.",
          control: (
            <Select value={s.notifications} onValueChange={(v) => v !== null && setting("notifications", v as NotifyChoice)} items={NOTIFY}>
              <SelectTrigger aria-label="Thread notifications" data-setting-control="notifications">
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
          description: "Light or dark for the whole app. System follows your OS.",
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
          id: "diffLayout",
          title: "Diff layout",
          description: "How a file's diff opens in the panel. A narrow panel is unified whichever you choose.",
          control: (
            <Segmented
              aria-label="Diff layout"
              fit
              itemData="diff-layout"
              value={prefs.diff.layout}
              onValueChange={(layout) => save({ diff: { ...prefs.diff, layout } })}
              options={[
                { value: "split", label: "Side by side" },
                { value: "unified", label: "Unified" },
              ]}
            />
          ),
        },
      ],
    },
    {
      id: "threads",
      label: "Threads",
      icon: GitBranch,
      heading: "Starting a thread",
      rows: [
        {
          id: "threadMode",
          title: "Where a new thread works",
          description:
            "Own worktree gives each thread a new git worktree branched from the review's tip, so several can run at once and each shows as pending until merged. Tip branch works on the tip itself. The composer remembers your last choice here.",
          control: (
            <Segmented
              aria-label="Where a new thread works"
              fit
              itemData="thread-mode-default"
              value={prefs.threadMode}
              onValueChange={(threadMode) => save({ threadMode })}
              options={[
                { value: "worktree", label: "Own worktree" },
                { value: "tip", label: "Tip branch" },
              ]}
            />
          ),
        },
      ],
    },
    {
      id: "agent",
      label: "Agent",
      icon: Bot,
      heading: "The /use-review skill",
      rows:
        about?.skill === null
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
            ],
    },
    {
      id: "files",
      label: "Files",
      icon: FolderOpen,
      heading: "Where things are kept",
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
      rows: SHORTCUTS.map((k) => ({ id: `key-${k.title}`, title: k.title, description: k.description, control: <Kbd>{k.keys}</Kbd> })),
    },
  ];
}

function SettingRow({ row }: { row: Row }) {
  return (
    <div className="flex items-center gap-6 border-b border-fg/10 py-3 last:border-b-0" data-setting={row.id}>
      <div className="grid min-w-0 flex-1 gap-0.5">
        <span className="text-sm font-medium">{row.title}</span>
        <p className="text-sm text-fg-muted">{row.description}</p>
        {row.detail}
      </div>
      {row.control !== undefined && <div className="flex shrink-0 items-center gap-2">{row.control}</div>}
    </div>
  );
}

/**
 * Settings, laid out as Brainstorm's: a nav of pages, and the chosen page's rows, each a title and what it does with
 * its control at the end. Each change saves at once, so there is no Save.
 */
export function SettingsDialog({
  open,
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
  const [pageId, setPageId] = useState<PageId>("general");
  const [skillNote, setSkillNote] = useState<string | null>(null);
  const now = useNow();
  const all = pages(prefs, save, about, () => void onSkill().then((note) => note !== null && setSkillNote(note)), skillNote, { state: update, now, onCheck, onDownload, onInstall });
  const page = all.find((p) => p.id === pageId) ?? all[0]!;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined} data-settings>
        <DialogHeader heading="Settings" />
        <div className="flex min-h-0 flex-1">
          <nav className="flex w-picker shrink-0 flex-col gap-1 border-r border-fg/10 p-3" aria-label="Settings pages">
            {all.map((p) => (
              <button
                key={p.id}
                type="button"
                aria-current={p.id === page.id ? "page" : undefined}
                onClick={() => setPageId(p.id)}
                className="flex h-8 items-center gap-2 rounded-md px-2 text-left text-sm text-fg-muted outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-selected aria-[current=page]:font-medium aria-[current=page]:text-fg [&_svg]:size-4 [&_svg]:shrink-0"
                data-settings-page={p.id}
              >
                <p.icon aria-hidden />
                {p.label}
              </button>
            ))}
          </nav>
          <ScrollPane inset={6} className="grid content-start gap-8 pt-5 pb-6" data-settings-body>
            <section className="grid" aria-label={page.heading}>
              <h3 className="pb-1 text-base font-semibold">{page.heading}</h3>
              {page.rows.map((row) => (
                <SettingRow key={row.id} row={row} />
              ))}
            </section>
          </ScrollPane>
        </div>
      </DialogContent>
    </Dialog>
  );
}
