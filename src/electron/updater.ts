import { app } from "electron";
import { autoUpdater as platformUpdater, type AppUpdater } from "electron-updater";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { MacZipUpdater } from "./macUpdater";
import { canCheck, installable, nextUpdateState, updateOffReason, type AppUpdateEvent, type AppUpdates, type AppUpdateState } from "../core/appUpdate";

/** Brainstorm's cadence: a first look soon after start, then a poll every half hour. */
const FIRST_CHECK_MS = 15_000;
const POLL_MS = 30 * 60_000;

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e)).split(/\r?\n/, 1)[0] ?? "";

/**
 * The installed app's updater. It reads the GitHub feed electron-builder wrote into resources/app-update.yml, downloads
 * a newer release as soon as it finds one, and installs it on the user's restart or on the next quit.
 */
export function createUpdater(): AppUpdates {
  // A local feed in place of GitHub's, as T3 Code's mock update server is, so an installed app on a temp home can be
  // updated end to end.
  const testFeed = process.env.REVIEW_UPDATE_FEED || null;
  const reason = process.env.REVIEW_RUNTIME === "private" ? "This private preview does not receive release updates." : updateOffReason({
    packaged: app.isPackaged,
    platform: process.platform,
    isolatedHome: Boolean(process.env.REVIEW_HOME) && testFeed === null,
    disabledByEnv: Boolean(process.env.REVIEW_DISABLE_AUTO_UPDATE),
    hasFeed: testFeed !== null || (app.isPackaged && existsSync(join(process.resourcesPath, "app-update.yml"))),
  });
  let state: AppUpdateState = reason === null ? { kind: "idle", checkedAt: null } : { kind: "off", reason };
  const listeners = new Set<(state: AppUpdateState) => void>();
  const apply = (event: AppUpdateEvent) => {
    const next = nextUpdateState(state, event);
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener(state);
  };

  // Squirrel.Mac, which electron-updater uses on macOS, only installs a build signed by the same Developer ID.
  const autoUpdater: AppUpdater | null = reason === null ? (process.platform === "darwin" ? new MacZipUpdater() : platformUpdater) : null;
  if (autoUpdater !== null) {
    // electron-updater logs to the console by default, which the packaged app has nowhere to show.
    autoUpdater.logger = null;
    if (testFeed !== null) autoUpdater.setFeedURL({ provider: "generic", url: testFeed });
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on("checking-for-update", () => apply({ kind: "checking" }));
    autoUpdater.on("update-available", (info) => apply({ kind: "found", version: info.version, download: autoUpdater.autoDownload }));
    autoUpdater.on("update-not-available", () => apply({ kind: "none", at: new Date().toISOString() }));
    autoUpdater.on("download-progress", (progress) => apply({ kind: "progress", percent: progress.percent }));
    autoUpdater.on("update-downloaded", (info) => apply({ kind: "downloaded", version: info.version }));
    autoUpdater.on("error", (e) => apply({ kind: "error", message: errorMessage(e) }));

    const check = () => {
      // A download or an install already under way has nothing to gain from another look.
      if (state.kind === "downloading" || state.kind === "installing") return;
      // The error event reports a failed check too; this only keeps the rejection from going unhandled.
      autoUpdater.checkForUpdates().catch(() => {});
    };
    setTimeout(check, FIRST_CHECK_MS).unref();
    setInterval(check, POLL_MS).unref();
  }

  const download = (): boolean => {
    if (autoUpdater === null || state.kind !== "available") return false;
    apply({ kind: "found", version: state.version, download: true });
    // The error event reports a failed download too.
    autoUpdater.downloadUpdate().catch(() => {});
    return true;
  };

  return {
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    check() {
      if (autoUpdater === null || !canCheck(state)) return false;
      autoUpdater.checkForUpdates().catch(() => {});
      return true;
    },
    download,
    setAutoDownload(on) {
      if (autoUpdater === null) return;
      autoUpdater.autoDownload = on;
      if (on) download();
    },
    install() {
      if (installable(state) === null) return false;
      apply({ kind: "install" });
      // After the HTTP answer goes out. Silent, then reopen the app, as T3 Code does; the quit runs main's before-quit,
      // which closes the server first. An app on a test feed isn't reopened: the Windows installer reopens it with the
      // user's environment, which would bring it back on the user's own home.
      setImmediate(() => {
        try {
          autoUpdater?.quitAndInstall(true, testFeed === null);
        } catch (e) {
          apply({ kind: "error", message: errorMessage(e) });
        }
      });
      return true;
    },
  };
}
