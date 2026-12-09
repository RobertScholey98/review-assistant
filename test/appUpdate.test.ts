import { describe, expect, test } from "vitest";
import { canCheck, macZipFor, nextUpdateState, updateOffReason, type AppUpdateEvent, type AppUpdateState, type UpdateHost } from "../src/core/appUpdate";

const run = (events: readonly AppUpdateEvent[], from: AppUpdateState = { kind: "idle", checkedAt: null }) => events.reduce(nextUpdateState, from);

describe("app update state", () => {
  test("a found update downloads, then waits for a restart", () => {
    expect(run([{ kind: "checking" }, { kind: "found", version: "0.2.0", download: true }, { kind: "progress", percent: 41.7 }])).toEqual({
      kind: "downloading",
      version: "0.2.0",
      percent: 41,
    });
    expect(run([{ kind: "checking" }, { kind: "found", version: "0.2.0", download: true }, { kind: "downloaded", version: "0.2.0" }])).toEqual({
      kind: "ready",
      version: "0.2.0",
    });
  });

  test("no update leaves it idle with the time it checked", () => {
    expect(run([{ kind: "checking" }, { kind: "none", at: "2026-11-07T20:00:00.000Z" }])).toEqual({ kind: "idle", checkedAt: "2026-11-07T20:00:00.000Z" });
  });

  test("a ready update survives a later poll that finds it again, finds nothing, or fails", () => {
    const ready: AppUpdateState = { kind: "ready", version: "0.2.0" };
    expect(run([{ kind: "checking" }, { kind: "found", version: "0.2.0", download: true }], ready)).toEqual(ready);
    expect(run([{ kind: "checking" }, { kind: "none", at: "x" }], ready)).toEqual(ready);
    expect(run([{ kind: "checking" }, { kind: "error", message: "offline" }], ready)).toEqual(ready);
  });

  test("a newer version found while one is ready downloads in its place", () => {
    expect(run([{ kind: "found", version: "0.3.0", download: true }], { kind: "ready", version: "0.2.0" })).toEqual({ kind: "downloading", version: "0.3.0", percent: 0 });
  });

  test("a failed install keeps the downloaded version, so the user can restart again", () => {
    const failed = run([{ kind: "install" }, { kind: "error", message: "installer exited 2" }], { kind: "ready", version: "0.2.0" });
    expect(failed).toEqual({ kind: "failed", message: "installer exited 2", version: "0.2.0" });
    expect(nextUpdateState(failed, { kind: "install" })).toEqual({ kind: "installing", version: "0.2.0" });
    // A poll while it waits doesn't throw the download away.
    expect(nextUpdateState(failed, { kind: "checking" })).toEqual(failed);
  });

  test("a failed check has nothing to install, and the next poll checks again", () => {
    const failed = run([{ kind: "checking" }, { kind: "error", message: "offline" }]);
    expect(failed).toEqual({ kind: "failed", message: "offline", version: null });
    expect(nextUpdateState(failed, { kind: "install" })).toEqual(failed);
    expect(nextUpdateState(failed, { kind: "checking" })).toEqual({ kind: "checking" });
  });

  test("off never moves", () => {
    const off: AppUpdateState = { kind: "off", reason: "x" };
    expect(run([{ kind: "checking" }, { kind: "found", version: "0.2.0", download: true }, { kind: "downloaded", version: "0.2.0" }], off)).toBe(off);
  });

  test("with automatic updates off, a found update waits for the user, and their download takes it from there", () => {
    const offered = run([{ kind: "checking" }, { kind: "found", version: "0.2.0", download: false }]);
    expect(offered).toEqual({ kind: "available", version: "0.2.0" });
    // A later poll that finds it again, finds it gone or fails keeps the offer, except that a gone release withdraws it.
    expect(run([{ kind: "checking" }, { kind: "found", version: "0.2.0", download: false }], offered)).toBe(offered);
    expect(run([{ kind: "checking" }, { kind: "error", message: "offline" }], offered)).toBe(offered);
    expect(run([{ kind: "checking" }, { kind: "none", at: "x" }], offered)).toEqual({ kind: "idle", checkedAt: "x" });
    // A newer release replaces the offer.
    expect(nextUpdateState(offered, { kind: "found", version: "0.3.0", download: false })).toEqual({ kind: "available", version: "0.3.0" });
    expect(run([{ kind: "found", version: "0.2.0", download: true }, { kind: "progress", percent: 12 }, { kind: "downloaded", version: "0.2.0" }], offered)).toEqual({
      kind: "ready",
      version: "0.2.0",
    });
  });

  test("The user can check from idle, an offer or a failed check, and not while one runs or a download or restart is under way", () => {
    expect(canCheck({ kind: "idle", checkedAt: null })).toBe(true);
    expect(canCheck({ kind: "available", version: "0.2.0" })).toBe(true);
    expect(canCheck({ kind: "failed", message: "offline", version: null })).toBe(true);
    expect(canCheck({ kind: "checking" })).toBe(false);
    expect(canCheck({ kind: "downloading", version: "0.2.0", percent: 3 })).toBe(false);
    expect(canCheck({ kind: "ready", version: "0.2.0" })).toBe(false);
    expect(canCheck({ kind: "failed", message: "installer exited 2", version: "0.2.0" })).toBe(false);
    expect(canCheck({ kind: "off", reason: "x" })).toBe(false);
  });
});

describe("updateOffReason", () => {
  const windows: UpdateHost = { packaged: true, platform: "win32", isolatedHome: false, disabledByEnv: false, hasFeed: true };

  test("an installed Windows or Mac app updates itself", () => {
    expect(updateOffReason(windows)).toBeNull();
    expect(updateOffReason({ ...windows, platform: "darwin" })).toBeNull();
  });

  test("names why every other build can't", () => {
    expect(updateOffReason({ ...windows, packaged: false })).toBe("Updates come with the installed app, not a build run from source.");
    expect(updateOffReason({ ...windows, isolatedHome: true })).toBe("Updates are off while REVIEW_HOME points at another home.");
    expect(updateOffReason({ ...windows, disabledByEnv: true })).toBe("REVIEW_DISABLE_AUTO_UPDATE turned updates off.");
    expect(updateOffReason({ ...windows, hasFeed: false })).toBe("This build has no update feed.");
    expect(updateOffReason({ ...windows, platform: "linux" })).toBe("Only the Windows and macOS apps update themselves.");
  });
});

describe("macZipFor", () => {
  const files = ["review-assistant-0.2.0-mac-arm64.zip", "review-assistant-0.2.0-mac-x64.zip", "review-assistant-0.2.0-mac-arm64.dmg"].map((name) => ({
    url: new URL(`https://github.com/RobertScholey98/review-assistant/releases/download/0.2.0/${name}`),
  }));

  test("picks the zip for this process's arch, so an Intel build under Rosetta stays Intel", () => {
    expect(macZipFor(files, "arm64")?.url.pathname).toMatch(/-mac-arm64\.zip$/);
    expect(macZipFor(files, "x64")?.url.pathname).toMatch(/-mac-x64\.zip$/);
  });

  test("finds nothing when the release has no zip for the arch", () => {
    expect(macZipFor(files.slice(1), "arm64")).toBeNull();
  });
});
