import { describe, expect, it } from "vitest";
import { installedExecutable } from "../src/core/installedApp";

describe("installedExecutable", () => {
  it("finds the exe beside the resources folder on Windows", () => {
    expect(installedExecutable("C:\\Users\\user\\AppData\\Local\\Programs\\review-assistant\\resources\\app", "win32")).toBe(
      "C:\\Users\\user\\AppData\\Local\\Programs\\review-assistant\\Review Assistant.exe",
    );
  });

  it("finds the binary inside the bundle on macOS", () => {
    expect(installedExecutable("/Applications/Review Assistant.app/Contents/Resources/app", "darwin")).toBe(
      "/Applications/Review Assistant.app/Contents/MacOS/Review Assistant",
    );
  });

  it("is null for a checkout", () => {
    expect(installedExecutable("C:\\Users\\user\\code\\review-assistant", "win32")).toBeNull();
    expect(installedExecutable("/Users/user/code/review-assistant", "darwin")).toBeNull();
  });

  it("is null for a checkout that happens to be called app", () => {
    expect(installedExecutable("/Users/user/code/app", "darwin")).toBeNull();
    expect(installedExecutable("/Users/user/code/resources/app", "darwin")).toBeNull();
  });
});
