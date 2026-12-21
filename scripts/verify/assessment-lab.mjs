// Probe the developer entry point using only throwaway repositories and homes.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const home = mkdtempSync(join(tmpdir(), "lab-check-"));
const env = {
  HOME: home,
  PATH: home + ":/usr/bin:/bin:/usr/sbin:/sbin",
  DEVELOPER_DIR: process.env.DEVELOPER_DIR,
  REVIEW_HOME: join(home, "decoy"),
};
const lab = (extra, ...args) =>
  JSON.parse(
    execFileSync(process.execPath, ["scripts/assessment-lab.mjs", ...args], {
      cwd: root,
      env: { ...env, ...extra },
      encoding: "utf8",
      stdio: "pipe",
    }),
  );
const git = (cwd, ...args) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: "pipe" }).trim();
try {
  const victim = join(home, "other");
  git(home, "init", "-q", victim);
  const config = join(victim, ".git/config");
  const before = readFileSync(config, "utf8");
  writeFileSync(join(victim, "unrelated"), "never stage");
  const redirect = { GIT_DIR: join(victim, ".git"), GIT_WORK_TREE: victim };
  let refused = false;
  try {
    lab(redirect, "create", "guide");
  } catch (error) {
    refused = String(error.stderr).includes("Git repository overrides");
  }
  assert.equal(readFileSync(config, "utf8"), before);
  assert.equal(git(victim, "status", "--porcelain"), "?? unrelated");
  assert.ok(refused);
  console.log("PASS inherited Git paths refused before staging, configuration or commit");
  const hook = join(home, "pre-commit");
  const touched = join(home, "hook-called");
  writeFileSync(hook, '#!/bin/sh\ntouch "$HOME/hook-called"\nexit 1\n', { mode: 0o700 });
  git(home, "config", "--global", "core.hooksPath", home);
  const guide = lab({}, "create", "guide");
  assert.ok(!existsSync(touched));
  const id = guide.caseId;
  const { consent } = lab({}, "plan", id);
  assert.throws(() => lab({ REVIEW_PAUSE_REQUESTS: "1" }, "run", id, consent));
  assert.throws(() => lab({}, "status", id));
  const result = lab({}, "run", id, consent);
  assert.equal(result.state, "complete");
  assert.equal(result.calls, 2);
  assert.equal(result.providerCalls, 0);
  assert.ok(!existsSync(env.REVIEW_HOME));
  console.log("PASS no hook, pause before reservation, guide and isolated home");
  const other = lab({}, "create", "guide");
  writeFileSync(join(other.repo, "input.css"), "input { color: blue; }\n");
  git(other.repo, "-c", "core.hooksPath=/dev/null", "commit", "-qam", "Unrecognised example");
  const plan = lab({}, "plan", other.caseId);
  const invalid = lab({}, "run", other.caseId, plan.consent);
  assert.equal(invalid.state, "failed");
  assert.equal(invalid.invalidAfterRepair, true);
  assert.equal(invalid.exhausted, false);
  assert.equal(invalid.repairs, 2);
  assert.equal(invalid.calls, 3);
  const report = lab({}, "summary", id, other.caseId);
  assert.equal(report.invalidAfterRepair, 1);
  assert.equal(report.exhausted, 0);
  assert.equal(report.adjudicated, 0);
  console.log("PASS two bounded structural corrections without lost delivery, invalid and exhausted counted separately");
} finally {
  rmSync(home, { recursive: true, force: true });
}
