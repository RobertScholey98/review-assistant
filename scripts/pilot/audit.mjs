// Regenerate every prompt offline. A fresh scripted ledger only accepts the
// recorded answer to that exact prompt at the same position in the run.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hash, Ledger } from "./ledger.mjs";
import { rehearse } from "./runner.mjs";

export async function audit(core, db, edits) {
  const stage = "paired";
  const status = db.status(stage);
  if (status.state !== "finished") throw Error("Complete paired assessment first");
  const { cases, consent } = db.get(stage, "manifest");
  const attempts = db.attempts(stage);
  const privateRoot = mkdtempSync(join(tmpdir(), "revdoc-audit-"));
  const copy = new Ledger(privateRoot, "scripted");
  let cursor = 0;
  const runs = new Set();
  const recorded = async ({ message, beforeSend }) => {
    const entry = attempts[cursor++];
    if (!entry || !entry.usage) throw Error("Missing answer in recorded sequence");
    const { job, n, weekly } = entry;
    const stored = db.saved(stage, job, n, message);
    if (!stored || !stored.run || runs.has(stored.run)) throw Error("Missing or reused session");
    runs.add(stored.run);
    beforeSend({ weekly, extraUsage: false, paidSpend: false });
    return { text: stored.text, run: stored.run, ...stored.usage };
  };
  try {
    await rehearse(core, copy, stage, cases, consent, recorded, "prepare");
    const run = () => rehearse(core, copy, stage, cases, consent, recorded, "run", edits);
    const review = db.get(stage, "usageReview");
    if (review) {
      await run().then(
        () => {
          throw Error("Missing checkpoint");
        },
        (err) => {
          if (err.message !== "Observed token stop reached") throw err;
        },
      );
      const checkpoint = copy.checkpoint();
      if (
        checkpoint.observedTokens !== review.observedTokens ||
        checkpoint.remainingStarts !== review.remainingStarts ||
        checkpoint.variants !== review.variants
      )
        throw Error("Different checkpoint");
      copy.acknowledge(checkpoint.receipt);
    }
    const replayed = await run();
    if (cursor !== attempts.length || replayed.received !== status.received) throw Error("Receipt count differs");
    const order = (rows) => rows.map(({ job, n, role }) => [job, n, role]);
    if (hash(order(attempts)) !== hash(order(copy.attempts(stage)))) throw Error("Attempt order differs");
    for (const { name } of cases) {
      for (const suffix of ["guide", "inventory", "pair", "comparison/original", "comparison/altered", "joint/original", "joint/altered"]) {
        const key = name + "/" + suffix;
        if (hash(db.get(stage, key) ?? null) !== hash(copy.get(stage, key) ?? null)) throw Error("Different saved result for " + key);
      }
    }
    return {
      promptsMatched: cursor,
      distinctSessions: runs.size,
      cases: cases.length,
      unavailable: replayed.cases.flatMap((c) => c.missing).length,
    };
  } finally {
    copy.close();
    rmSync(privateRoot, { recursive: true, force: true });
  }
}
