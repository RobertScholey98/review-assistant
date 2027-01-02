import { randomUUID, randomInt } from "node:crypto";
import { hash } from "./ledger.mjs";

function shuffle(rows) {
  for (let i = rows.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [rows[i], rows[j]] = [rows[j], rows[i]];
  }
  return rows;
}

// The first four preselected entries are designated for human inventory.
// They are fixed before results and cannot be replaced by successful cases.
function manifest(db) {
  const m = db.get("paired", "manifest");
  if (!m || m.mode !== db.mode) throw Error("Unknown study");
  return m;
}
export function assignments(db) {
  return manifest(db)
    .cases.slice(0, 4)
    .map(({ name, data }) => ({ name, pin: hash(data), snapshot: data }));
}
export function label(core, db, name, pin, input) {
  if (db.status("paired").state !== "finished" || !assignments(db).some((p) => p.name === name && p.pin === pin))
    throw Error("Unknown or stale label");
  db.seal("paired", "label/" + name, core.labels.parse(input));
}
export function reveal(db) {
  const stage = "paired";
  if (db.status(stage).state !== "finished" || assignments(db).some((a) => !db.get(stage, "label/" + a.name)))
    throw Error("Seal all four blind readings");
  let rows = db.get(stage, "shuffle");
  if (!rows) {
    rows = [];
    for (const { name } of manifest(db).cases) {
      for (const variant of ["original", "altered"]) {
        const pair = db.get(stage, name + "/pair");
        const guide = variant === "original" ? db.get(stage, name + "/guide")?.value : pair?.altered;
        for (const arm of ["comparison", "joint"]) {
          const out = db.get(stage, name + "/" + arm + "/" + variant)?.value;
          for (const card of out?.advisory.shown ?? []) {
            rows.push({ id: randomUUID(), name, arm, variant, guide, card, targets: variant === "altered" ? pair.seeds : [] });
          }
        }
      }
    }
    db.seal(stage, "shuffle", shuffle(rows));
  }
  // Omit subject IDs (potential clues to which method ran). Keep the evidence.
  return rows.map(({ id, name, guide, card, targets }) => ({
    id,
    name,
    guide,
    targets,
    kinds: card.kinds,
    reasons: card.reasons,
    evidence: card.evidence,
  }));
}

function disposition(db, ratings) {
  const stage = "paired";
  const rows = db.get(stage, "shuffle");
  if (!rows || !Array.isArray(ratings) || rows.length !== ratings.length || new Set(ratings.map((r) => r.id)).size !== rows.length)
    throw Error("Rate every displayed finding once");
  const results = {};
  const cases = manifest(db).cases;
  for (const arm of ["comparison", "joint"]) {
    const stats = (results[arm] = {
      planted: 2 * cases.length,
      detected: 0,
      useful: 0,
      noise: 0,
      duplicate: 0,
      shown: 0,
      overflow: 0,
      unavailable: 0,
      unseeded: 0,
      blind: [],
    });
    for (const { name } of cases) {
      const hits = new Set();
      if (!db.get(stage, name + "/pair")?.seeds) stats.unseeded++;
      for (const variant of ["original", "altered"]) {
        const value = db.get(stage, name + "/" + arm + "/" + variant)?.value;
        if (!value) stats.unavailable++;
        else stats.overflow += value.advisory.overflow.length;
      }
      for (const row of rows.filter((r) => r.arm === arm && r.name === name)) {
        const rating = ratings.find((r) => r.id === row.id);
        if (!rating?.reason?.trim()) throw Error("Explain each disposition");
        if (row.variant === "original") {
          if (!["useful", "noise", "duplicate"].includes(rating.verdict)) throw Error("Rate the original guide");
          stats[rating.verdict]++;
          stats.shown++;
        } else {
          if (!Array.isArray(rating.detected) || rating.detected.some((k) => !row.targets.some((t) => t.id === k)))
            throw Error("Unknown seeded issue");
          for (const id of rating.detected) hits.add(id);
        }
      }
      stats.detected += hits.size;
    }
  }
  return results;
}

export function rate(core, db, ratings) {
  const results = disposition(db, ratings);
  db.seal("paired", "ratings", { ratings, results });
  return forAlignment(core, db);
}
export function forAlignment(core, db) {
  if (!db.get("paired", "ratings")) throw Error("Rate the shuffled findings before matching");
  return Object.fromEntries(
    assignments(db).map(({ name }) => [
      name,
      Object.fromEntries(
        ["comparison", "joint"].map((arm) => {
          const out = db.get("paired", name + "/" + arm + "/original")?.value;
          return [arm, out ? core.show(out) : null];
        }),
      ),
    ]),
  );
}
export function adjudicate(core, db, alignment) {
  const stage = "paired";
  const results = db.get(stage, "ratings")?.results;
  if (!results) throw Error("Seal the ratings first");
  for (const [arm, stats] of Object.entries(results)) {
    for (const { name } of assignments(db)) {
      const labels = db.get(stage, "label/" + name);
      const original = db.get(stage, name + "/" + arm + "/original")?.value;
      if (labels && original) {
        const scored = core.score(labels, original, alignment[name][arm]);
        stats.blind.push({ name, decisions: scored.decisions, findings: scored.findings, limitations: scored.limitations });
      }
    }
  }
  db.seal(stage, "adjudication", { alignment, results });
  return results;
}
