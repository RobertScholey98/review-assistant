import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, expect, it } from "vitest";
import { configureLaunch, reviewHome } from "../src/server/appData";
import { disposeTemps, tempDir } from "./helpers";

afterAll(disposeTemps);
it("isolates the Finder and CLI launch profiles of a side-by-side build", () => {
  const home = tempDir("preview-home-");
  const marker = pathToFileURL(join(home, "preview"));
  const plain: NodeJS.ProcessEnv = { HOME: home, APPDATA: home };
  configureLaunch(plain, marker);
  expect(plain.REVIEW_RUNTIME).toBeUndefined();
  writeFileSync(marker, "private\n");
  configureLaunch(plain, marker);
  expect(plain.REVIEW_RUNTIME).toBe("private");
  expect(plain.REVIEW_HOME).toBeUndefined();
  const previous = reviewHome(plain);
  writeFileSync(marker, "hc-123456abcdef\n");
  const cli = { ...plain, REVIEW_RUNTIME: "private" };
  const finder: NodeJS.ProcessEnv = { HOME: home, APPDATA: home };
  configureLaunch(cli, marker);
  configureLaunch(finder, marker);
  expect(reviewHome(cli)).toBe(previous + "-hc-123456abcdef");
  expect(reviewHome(finder)).toBe(reviewHome(cli));
  expect(finder.REVIEW_RUNTIME).toBe("private");
  expect(finder.REVIEW_MODEL).toBeUndefined();
  expect(finder.REVIEW_EFFORT).toBeUndefined();
  configureLaunch(finder, marker);
  expect(reviewHome(finder)).toBe(reviewHome(cli));

  const isolated = { ...plain, REVIEW_HOME: join(home, "test"), REVIEW_PROVIDER: "claudeAgent", REVIEW_MODEL: "custom", REVIEW_EFFORT: "high" };
  configureLaunch(isolated, marker);
  expect(isolated).toMatchObject({ REVIEW_HOME: join(home, "test"), REVIEW_MODEL: "custom", REVIEW_EFFORT: "high" });
  writeFileSync(marker, "hc-../existing");
  expect(() => configureLaunch(plain, marker)).toThrow(/Unrecognised/);
});

it("pins the RC to its own default or disposable case and fails closed on a broken package", () => {
  const user = tempDir("candidate-");
  const root = join(user, "Library", "Application Support", "revdoc-rc-2.1.0");
  const installed = join(user, "installed");
  const marker = pathToFileURL(join(user, "runtime", "preview"));
  mkdirSync(join(user, "runtime"));
  mkdirSync(installed);
  writeFileSync(join(user, "package.json"), JSON.stringify({ name: "revdoc-rc" }));
  const env: NodeJS.ProcessEnv = { HOME: user, REVIEW_HOME: installed, REVIEW_RUNTIME: "external" };
  expect(() => configureLaunch(env, marker)).toThrow(/RC marker/);
  writeFileSync(marker, "private");
  expect(() => configureLaunch(env, marker)).toThrow(/RC marker/);
  writeFileSync(marker, "rc-2.1.0\n");
  expect(configureLaunch(env, marker)).toBe("rc");
  expect(env.REVIEW_RUNTIME).toBe("private");
  expect(reviewHome(env)).toBe(join(root, "profile"));
  env.REVDOC_RC_CASE = "../installed";
  expect(() => configureLaunch(env, marker)).toThrow(/case ID/);
  env.REVDOC_RC_CASE = "12345678abcdef01";
  configureLaunch(env, marker);
  expect(reviewHome(env)).toBe(join(root, "cases", env.REVDOC_RC_CASE));
  if (process.platform !== "win32") {
    mkdirSync(root, { recursive: true });
    symlinkSync(installed, join(root, "cases"));
    expect(() => configureLaunch(env, marker)).toThrow(/isolated RC/);
  }
});
