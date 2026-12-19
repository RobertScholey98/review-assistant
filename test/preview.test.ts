import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, expect, it } from "vitest";
import { usePrivatePreview, reviewHome } from "../src/server/appData";
import { disposeTemps, tempDir } from "./helpers";

afterAll(disposeTemps);
it("isolates the Finder and CLI launch profiles of a side-by-side build", () => {
  const home = tempDir("preview-home-");
  const marker = pathToFileURL(join(home, "preview"));
  const plain: NodeJS.ProcessEnv = { HOME: home, APPDATA: home };
  usePrivatePreview(plain, marker);
  expect(plain.REVIEW_RUNTIME).toBeUndefined();
  writeFileSync(marker, "private\n");
  usePrivatePreview(plain, marker);
  expect(plain.REVIEW_RUNTIME).toBe("private");
  expect(plain.REVIEW_HOME).toBeUndefined();
  const previous = reviewHome(plain);
  writeFileSync(marker, "hc-123456abcdef\n");
  const cli = { ...plain, REVIEW_RUNTIME: "private" };
  const finder: NodeJS.ProcessEnv = { HOME: home, APPDATA: home };
  usePrivatePreview(cli, marker);
  usePrivatePreview(finder, marker);
  expect(reviewHome(cli)).toBe(previous + "-hc-123456abcdef");
  expect(reviewHome(finder)).toBe(reviewHome(cli));
  expect(finder.REVIEW_RUNTIME).toBe("private");
  expect(finder.REVIEW_MODEL).toBeUndefined();
  expect(finder.REVIEW_EFFORT).toBeUndefined();
  usePrivatePreview(finder, marker);
  expect(reviewHome(finder)).toBe(reviewHome(cli));

  const isolated = { ...plain, REVIEW_HOME: join(home, "test"), REVIEW_PROVIDER: "claudeAgent", REVIEW_MODEL: "custom", REVIEW_EFFORT: "high" };
  usePrivatePreview(isolated, marker);
  expect(isolated).toMatchObject({ REVIEW_HOME: join(home, "test"), REVIEW_MODEL: "custom", REVIEW_EFFORT: "high" });
  writeFileSync(marker, "hc-../existing");
  expect(() => usePrivatePreview(plain, marker)).toThrow(/Unrecognised/);
});
