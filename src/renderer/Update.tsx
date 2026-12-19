import { ArrowDownToLine, RefreshCw, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Hint } from "@/components/ui/tooltip";
import { canCheck, installable, type AppUpdateState } from "../core/appUpdate";
import { age, useNow } from "./time";

/** What the user can do about the update now, which the title bar and Settings both offer. */
export type UpdateMove = "check" | "download" | "install" | null;

export function updateMove(state: AppUpdateState | null): UpdateMove {
  if (state === null) return null;
  if (installable(state) !== null) return "install";
  if (state.kind === "available") return "download";
  return canCheck(state) ? "check" : null;
}

/** When Review Assistant last looked, as Settings and the update hint say it. */
export function checkedText(checkedAt: string | null, now: number): string {
  if (checkedAt === null) return "Not checked yet";
  const ago = age(checkedAt, now);
  return ago === "now" ? "Checked now" : /^\d+[mhd]$/.test(ago) ? `Checked ${ago} ago` : `Checked on ${ago}`;
}

/** One line on where updating stands, in Settings' Updates row and the update button's hint. */
export function updateStatus(state: AppUpdateState | null, now: number): string {
  if (state === null) return "Looking for the updater…";
  switch (state.kind) {
    case "off":
      return state.reason;
    case "idle":
      if (!state.checkedAt) return checkedText(null, now);
      return `Up to date. ${checkedText(state.checkedAt, now)}.`;
    case "checking":
      return "Checking for updates…";
    case "available":
      return `Review Assistant ${state.version} is out. Download it when you're ready.`;
    case "downloading":
      return `Downloading Review Assistant ${state.version} · ${state.percent}%`;
    case "ready":
      return `Review Assistant ${state.version} is downloaded. Restart to install it; quitting installs it too.`;
    case "installing":
      return `Restarting into Review Assistant ${state.version}…`;
    case "failed":
      return state.version === null ? `The last check failed: ${state.message}` : `Review Assistant ${state.version} didn't install: ${state.message}`;
  }
}

const MOVE_LABEL: Record<NonNullable<UpdateMove>, string> = { check: "Check for updates", download: "Download update", install: "Restart to update" };

export type UpdateActions = {
  state: AppUpdateState | null;
  check: () => void;
  download: () => void;
  install: () => void;
  openSettings: () => void;
};

/** One fixed spot for the next update action, including while the sidebar is closed. */
export function UpdateButton(updates: UpdateActions) {
  const { state } = updates;
  const now = useNow();
  const move = updateMove(state);
  const status = updateStatus(state, now);
  const off = state?.kind === "off";
  const busy = !off && move === null;
  const action = move ? updates[move] : off ? updates.openSettings : undefined;
  const name = move ? MOVE_LABEL[move] : off ? "Open update settings" : undefined;
  const Icon = move === "download" ? ArrowDownToLine : move === "install" ? RotateCw : RefreshCw;
  return (
    <Hint name={name} label={status} side="bottom" align="end">
      <Button variant="ghost" size="icon-xs" aria-label={name ?? status} aria-description={name ? status : undefined}
        aria-disabled={busy || undefined} aria-busy={busy || undefined} onClick={action}
        data-update-button={state?.kind ?? "loading"} data-update-install={move === "install" || undefined}>
        {busy ? <Spinner aria-hidden /> : <Icon aria-hidden className={move === "download" || move === "install" ? "text-accent" : undefined} />}
      </Button>
    </Hint>
  );
}
