import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync } from "node:fs";
import { agent } from "./claude.mjs";

export const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const observedTokenStop = 1000000;
const finalTokenStop = 1300000;
function tokens(calls) {
  return calls.reduce((total, { usage: u }) => total + (u ? u.input + u.output + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0) : 0), 0);
}
export const policy = Object.freeze({
  version: 3,
  agent,
  ceiling: 150,
  prior: 13,
  weekly: 60,
  rise: 10,
  // Protect the nine primary calls. A repair cannot borrow the next case's allowance.
  stages: {
    smoke: { cases: 3, guide: 3, inventory: 3, comparison: 3, joint: 0, repairs: 1, total: 10 },
    paired: { cases: 12, guide: 12, inventory: 12, comparison: 24, joint: 24, repairs: 8, total: 80 },
    supervised: { cases: 8, guide: 0, inventory: 8, comparison: 8, joint: 0, repairs: 2, total: 18 },
  },
});

function alive(pid) {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code !== "ESRCH";
  }
}
export function privateDirectory(home) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const stat = lstatSync(home);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077) throw Error("Expected private pilot storage");
  return home;
}

// One file per study, outside the installed app and all review profiles.
// A transaction reserves the allowance before the SDK can receive a prompt.
// A receipt without an answer is never replayed, even across process death.
export class Ledger {
  #db;
  constructor(home, mode) {
    const path = join(privateDirectory(home), "pilot.sqlite");
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      const st = lstatSync(path + suffix, { throwIfNoEntry: false });
      if (st && (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid())) throw Error("Unexpected pilot file");
    }
    const db = (this.#db = new DatabaseSync(path));
    db.exec(`PRAGMA busy_timeout=2000; PRAGMA synchronous=FULL;
   CREATE TABLE IF NOT EXISTS identity (id INTEGER PRIMARY KEY, mode TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS stage (name TEXT PRIMARY KEY, consent TEXT NOT NULL, owner INTEGER, state TEXT, baseline REAL, latest REAL);
   CREATE TABLE IF NOT EXISTS attempt (stage TEXT, job TEXT, role TEXT, n INTEGER, prompt TEXT, started INTEGER, weekly REAL, result TEXT, PRIMARY KEY(stage,job,n));
   CREATE TABLE IF NOT EXISTS receipt (stage TEXT, key TEXT, value TEXT, PRIMARY KEY(stage,key));`);
    db.prepare("INSERT OR IGNORE INTO identity VALUES(1,?)").run(mode);
    if (db.prepare("SELECT mode FROM identity WHERE id=1").get().mode !== mode) {
      db.close();
      throw Error("Cannot mix scripted and subscription receipts");
    }
    this.mode = mode;
  }
  #write(make) {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = make();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }
  #stage(stage) {
    return this.#db.prepare("SELECT * FROM stage WHERE name=?").get(stage);
  }
  #active(stage) {
    const row = this.#stage(stage);
    if (row?.state !== "running" || row.owner !== process.pid || process.env.REVIEW_PAUSE_REQUESTS === "1")
      throw Error("Study stopped or paused");
    return row;
  }
  check(stage) {
    this.#active(stage);
  }
  start(stage, consent, resume = false) {
    if (!Object.hasOwn(policy.stages, stage) || !consent || process.env.REVIEW_PAUSE_REQUESTS === "1")
      throw Error("Stage unavailable or paused");
    this.#write(() => {
      const prior = this.#stage(stage);
      if (resume && (!prior || stage !== "paired" || !this.get(stage, "drafted"))) throw Error("Prepare the guides first");
      if (
        prior &&
        (prior.consent !== consent || (!(resume && prior.state === "prepared") && (prior.state !== "running" || alive(prior.owner))))
      )
        throw Error("Stage already claimed or closed");
      if (this.#db.prepare("SELECT 1 FROM stage WHERE name<>? AND state='running'").get(stage)) throw Error("Another stage is active");
      if (this.#db.prepare("SELECT 1 FROM attempt WHERE result IS NULL").get()) throw Error("Unconfirmed attempt. No automatic replay.");
      this.#db
        .prepare("INSERT INTO stage VALUES(?,?,?,'running',NULL,NULL) ON CONFLICT(name) DO UPDATE SET owner=excluded.owner,state='running'")
        .run(stage, consent, process.pid);
    });
  }
  stop(stage) {
    this.#write(() => {
      const row = this.#stage(stage);
      if (!row) throw Error("Stage has not started");
      this.#db.prepare("UPDATE stage SET state='stopped' WHERE name=? AND state IN ('running','prepared','halted')").run(stage);
    });
  }
  end(stage, state) {
    this.#write(() => {
      if (state === "finished" || state === "prepared") this.#active(stage);
      this.#db.prepare("UPDATE stage SET state=?, owner=NULL WHERE name=? AND state='running' AND owner=?").run(state, stage, process.pid);
    });
  }
  get(stage, key) {
    const row = this.#db.prepare("SELECT value FROM receipt WHERE stage=? AND key=?").get(stage, key);
    return row && JSON.parse(row.value);
  }
  seal(stage, key, value) {
    this.#write(() => {
      const state = this.#stage(stage)?.state;
      if (state !== "finished") this.#active(stage);
      this.#db.prepare("INSERT INTO receipt VALUES (?,?,?)").run(stage, key, JSON.stringify(value));
    });
  }
  attempts(stage) {
    return this.#db
      .prepare("SELECT job,role,n,started,weekly,result FROM attempt WHERE stage=? ORDER BY rowid")
      .all(stage)
      .map(({ result, ...r }) => ({ ...r, usage: result ? JSON.parse(result).usage : null }));
  }
  checkTokens() {
    const reviewed = this.get("paired", "usageReview");
    if (tokens(this.attempts("paired")) >= (reviewed ? finalTokenStop : observedTokenStop)) throw Error("Observed token stop reached");
  }
  // The optional token checkpoint is separate from the subscription and
  // request limits. Never reopen stopped, uncertain or metered-out work.
  checkpoint() {
    const stage = "paired";
    const status = this.status(stage);
    const calls = this.attempts(stage);
    const count = tokens(calls);
    const variants = this.get(stage, "variants");
    if (
      status.state !== "halted" ||
      !variants ||
      this.get(stage, "usageReview") ||
      calls.length < 60 ||
      calls.length >= status.stageLimit ||
      status.received !== calls.length ||
      !Number.isSafeInteger(count) ||
      count < observedTokenStop ||
      count >= finalTokenStop ||
      tokens(calls.slice(0, -1)) >= observedTokenStop ||
      status.weekly === null ||
      status.baseline === null ||
      status.weekly >= Math.min(policy.weekly, status.baseline + policy.rise)
    )
      throw Error("No eligible token checkpoint");
    const review = {
      consent: this.#stage(stage).consent,
      variants,
      status,
      observedTokens: count,
      finalTokenStop,
      remainingStarts: status.stageLimit - calls.length,
    };
    return { ...review, receipt: hash(review) };
  }
  acknowledge(receipt) {
    return this.#write(() => {
      const review = this.checkpoint();
      if (receipt !== review.receipt || process.env.REVIEW_PAUSE_REQUESTS === "1") throw Error("Check the exact usage receipt");
      this.#db.prepare("INSERT INTO receipt VALUES ('paired','usageReview',?)").run(JSON.stringify(review));
      this.#db.prepare("UPDATE stage SET state='prepared' WHERE name='paired' AND state='halted'").run();
      return this.status("paired");
    });
  }
  status(stage) {
    const row = this.#stage(stage);
    const calls = this.attempts(stage);
    const total = policy.prior + Number(this.#db.prepare("SELECT count(*) AS n FROM attempt").get().n);
    return {
      mode: this.mode,
      stage,
      state: row?.state ?? "ready",
      baseline: row?.baseline ?? null,
      weekly: row?.latest ?? null,
      reserved: calls.length,
      repairs: calls.filter((c) => c.n > 1).length,
      received: calls.filter((c) => c.usage).length,
      stageLimit: policy.stages[stage].total,
      totalIncludingCalibration: total,
      remaining: policy.ceiling - total,
    };
  }
  saved(stage, job, n, message) {
    const row = this.#db.prepare("SELECT prompt,result FROM attempt WHERE stage=? AND job=? AND n=?").get(stage, job, n);
    if (!row) return;
    if (row.prompt !== message || !row.result) throw Error("Changed prompt or uncertain dispatch");
    return JSON.parse(row.result);
  }
  reserve(stage, job, role, n, message) {
    return this.#write(() => {
      this.#active(stage);
      const cap = policy.stages[stage];
      const calls = this.attempts(stage);
      if (
        !["guide", "inventory", "comparison", "joint"].includes(role) ||
        ![1, 2].includes(n) ||
        !cap[role] ||
        this.status(stage).totalIncludingCalibration >= policy.ceiling ||
        calls.length >= cap.total ||
        (n === 1
          ? calls.filter((c) => c.n === 1 && c.role === role).length >= cap[role]
          : !calls.some((c) => c.job === job && c.role === role && c.n === 1 && c.usage) ||
            calls.filter((c) => c.n === 2).length >= cap.repairs)
      )
        return false;
      if (calls.some((c) => !c.usage)) throw Error("Unconfirmed attempt");
      this.#db.prepare("INSERT INTO attempt VALUES(?,?,?,?,?,?,NULL,NULL)").run(stage, job, role, n, message, Date.now());
      return true;
    });
  }
  meter(stage, usage, job, n) {
    const blocked = this.#write(() => {
      const row = this.#active(stage);
      const w = usage.weekly;
      if (!Number.isFinite(w) || w < 0 || usage.extraUsage !== false || usage.paidSpend !== false)
        throw Error("Missing subscription confirmation");
      const baseline = row.baseline ?? w;
      const stop = w >= policy.weekly || w >= baseline + policy.rise;
      this.#db.prepare("UPDATE stage SET baseline=?,latest=?,state=? WHERE name=?").run(baseline, w, stop ? "limit" : "running", stage);
      if (!stop && job !== undefined) {
        const r = this.#db
          .prepare("UPDATE attempt SET weekly=? WHERE stage=? AND job=? AND n=? AND weekly IS NULL AND result IS NULL")
          .run(w, stage, job, n);
        if (!r.changes) throw Error("No matching unsent reservation");
      }
      return stop;
    });
    if (blocked) throw Error("Weekly subscription stop reached");
  }
  receive(stage, job, n, { text, run, ...usage }) {
    this.#write(() => {
      this.#active(stage);
      const result = JSON.stringify({ text, run, usage });
      const r = this.#db
        .prepare("UPDATE attempt SET result=? WHERE stage=? AND job=? AND n=? AND weekly IS NOT NULL AND result IS NULL")
        .run(result, stage, job, n);
      if (!r.changes) throw Error("No matching sent reservation");
    });
  }
  close() {
    this.#db.close();
  }
}
