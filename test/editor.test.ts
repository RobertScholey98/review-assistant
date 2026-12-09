import { describe, expect, it } from "vitest";
import { vsCode } from "../src/server/editor";

const on = (...paths: string[]) => {
  const there = new Set(paths);
  return (path: string) => there.has(path);
};

describe("vsCode", () => {
  it("runs Code.exe beside the code.cmd on the Windows PATH, never the .cmd", () => {
    const env = { PATH: "C:\\Windows;C:\\Users\\user\\AppData\\Local\\Programs\\Microsoft VS Code\\bin", LOCALAPPDATA: "C:\\Users\\user\\AppData\\Local" };
    const exe = "C:\\Users\\user\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe";
    expect(vsCode("win32", env, on("C:\\Users\\user\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd", exe))).toBe(exe);
  });

  it("finds a Windows install that isn't on the PATH where its installers put it", () => {
    const env = { PATH: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\user\\AppData\\Local", ProgramFiles: "C:\\Program Files" };
    expect(vsCode("win32", env, on("C:\\Program Files\\Microsoft VS Code\\Code.exe"))).toBe("C:\\Program Files\\Microsoft VS Code\\Code.exe");
    expect(vsCode("win32", env, on())).toBeNull();
  });

  it("runs the script inside the macOS app, which an app started from the Dock finds without a PATH", () => {
    const script = "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code";
    expect(vsCode("darwin", { PATH: "/usr/bin:/bin" }, on(script), "/Users/user")).toBe(script);
    const mine = "/Users/user/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code";
    expect(vsCode("darwin", { PATH: "/usr/bin:/bin" }, on(mine), "/Users/user")).toBe(mine);
    expect(vsCode("darwin", { PATH: "/usr/bin:/usr/local/bin" }, on("/usr/local/bin/code"), "/Users/user")).toBe("/usr/local/bin/code");
  });

  it("takes code from the PATH on Linux", () => {
    expect(vsCode("linux", { PATH: "/usr/bin:/snap/bin" }, on("/snap/bin/code"))).toBe("/snap/bin/code");
    expect(vsCode("linux", { PATH: "/usr/bin" }, on())).toBeNull();
  });
});
