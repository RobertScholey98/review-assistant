// Probe the developer entry point using only throwaway repositories and homes.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const home = mkdtempSync(join(tmpdir(), "lab-check-"));
const env = {
  HOME: home,
  GIT_COMMITTER_DATE: "2026-09-01T12:00:00Z",
  GIT_AUTHOR_DATE: "2026-09-01T12:00:00Z",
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
  assert.deepEqual(lab({}, "summary", id).unscored, [{ caseId: id, state: "not-run" }]);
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
  {
    const dir = home;
    writeFileSync(
      join(dir, "human.json"),
      JSON.stringify({
        decisions: [
          { id: "border", description: "Lighter border", critical: false, unchanged: false, cosmetic: false },
          { id: "background", description: "Darker background", critical: false, unchanged: false, cosmetic: false },
          { id: "radius", description: "8px radius", critical: true, unchanged: false, cosmetic: false },
        ],
        findings: [{ id: "omitted", description: "Missing radius explanation", critical: true }],
        extraPrompts: 0,
        interventions: [],
      }),
    );
    writeFileSync(
      join(dir, "links.json"),
      JSON.stringify({
        decisions: [
          { human: "border", observed: "border" },
          { human: "radius", observed: "radius" },
          { human: "background", observed: "background" },
        ],
        findings: [{ human: "omitted", observed: "f1" }],
        reopened: [],
        approvalLosses: [],
        dismissals: [],
      }),
    );
    const a = lab({}, "create", "blind"),
      id = a.caseId;
    const screen = lab({}, "plan", id);
    assert.equal(screen.maximumCalls, 4);
    assert.throws(() => lab({}, "run", id, "wrong"));
    const result = lab({}, "run", id, screen.consent);
    assert.equal(result.state, "complete");
    assert.equal(result.providerCalls, 0);
    assert.throws(() => lab({}, "reveal", id));
    lab({}, "label", id, join(dir, "human.json"));
    assert.equal(lab({}, "reveal", id).findings.length, 1);
    const report = lab({}, "match", id, join(dir, "links.json"));
    assert.deepEqual(report, lab({}, "report", id));
    assert.equal(report.comparison.decisions.matched, 3);
    assert.equal(report.comparison.findings.matched, 1);
    assert.equal(lab({}, "summary", id).adjudicated, 1);
    console.log("PASS consent, blind seal, reveal, alignment, repeated report and summary, 3 decisions + 1 finding. All scripted.");
    const db = new DatabaseSync(join(dirname(a.options), "review.db"), { readOnly: true });
    const responses = db
      .prepare("SELECT input_json,result_json FROM reader_job ORDER BY id")
      .all()
      .map((r) => ({
        promptDigest: createHash("sha256")
          .update(JSON.stringify(JSON.parse(r.input_json).message))
          .digest("hex"),
        text: JSON.parse(r.result_json),
        simulatedMicros: 50,
      }));
    db.close();
    for (const limit of [1, 2]) {
      const b = lab({}, "create", "blind"),
        bid = b.caseId;
      const model = { provider: "claudeAgent", model: "offline-test-v1", effort: "high" };
      const config = JSON.parse(readFileSync(b.options));
      writeFileSync(b.options, JSON.stringify({ ...config, ...model, calls: limit, cohort: "held-out" }));
      const tape = join(dirname(b.options), "replay.json");
      writeFileSync(tape, JSON.stringify({ ...model, responses }));
      const plan = lab({}, "plan", bid),
        run = lab({}, "run", bid, plan.consent);
      assert.equal(run.state, limit === 1 ? "failed" : "complete");
      assert.equal(run.calls, limit);
      assert.equal(run.exhausted, limit === 1);
      assert.deepEqual(lab({}, "run", bid, plan.consent), run);
      assert.throws(() => lab({}, "summary", id, bid));
      if (limit === 1) {
        rmSync(tape);
        assert.equal(lab({}, "stop", bid).state, "stopped");
      } else {
        const duplicate = lab({ GIT_COMMITTER_DATE: "2026-09-02T12:00:00Z" }, "create", "blind");
        writeFileSync(
          duplicate.options,
          JSON.stringify({ ...config, ...model, calls: limit, cohort: "held-out", caseId: duplicate.caseId }),
        );
        writeFileSync(join(dirname(duplicate.options), "replay.json"), JSON.stringify({ ...model, responses }));
        const preview = lab({}, "plan", duplicate.caseId);
        const mismatch = lab({}, "run", duplicate.caseId, preview.consent);
        assert.equal(mismatch.state, "failed");
        assert.equal(mismatch.waiting, false);
        assert.equal(mismatch.replayMismatch, true);
        assert.equal(mismatch.reservedMicros, 0);
        assert.equal(mismatch.calls, 0);
        assert.equal(mismatch.changeSet, run.changeSet);
        assert.throws(() => lab({}, "summary", bid, duplicate.caseId), /distinct, identified change sets/);
        console.log("PASS no debit for unmatched tape and no duplicate held-out diff under another ID or commit date");
      }
      console.log(
        "PASS exact prerecorded prompts, different model, limit",
        limit,
        "state",
        run.state,
        "cohort separation and idempotent restart. Synthetic rehearsal only.",
      );
    }
    assert.ok(!existsSync(env.REVIEW_HOME));
    assert.throws(() => lab({}, "plan", "../../escape"));
    console.log("PASS environment isolation, case path validation. No providers.");
  }
  const withheld = lab({}, "create", "blind");
  const options = JSON.parse(readFileSync(withheld.options));
  writeFileSync(withheld.options, JSON.stringify({ ...options, paths: ["absent.css"] }));
  const pinned = lab({}, "plan", withheld.caseId);
  const observed = lab({}, "run", withheld.caseId, pinned.consent);
  assert.equal(observed.calls, 1);
  assert.equal(observed.validatedPasses, 1);
  assert.equal(observed.hostComparison, true);
  const counted = lab({}, "summary", withheld.caseId);
  assert.equal(counted.startedPasses, 1);
  assert.equal(counted.validatedPasses, 1);
  assert.equal(counted.hostComparisons, 1);
  lab({}, "label", withheld.caseId, join(home, "human.json"));
  const revealed = lab({}, "reveal", withheld.caseId);
  assert.ok(revealed.limitations.length > 0);
  assert.equal(revealed.findings.length, 0);
  const empty = join(home, "unchecked.json");
  writeFileSync(empty, JSON.stringify({ decisions: [], findings: [], dismissals: [], reopened: [], approvalLosses: [] }));
  const excluded = lab({}, "match", withheld.caseId, empty);
  assert.equal(excluded.comparison.clean, false);
  assert.equal(excluded.comparison.falseAlarms.length, 0);
  console.log("PASS host comparison counted separately and withheld inputs stay unchecked");
} finally {
  rmSync(home, { recursive: true, force: true });
}
