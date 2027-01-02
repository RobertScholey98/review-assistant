// Developer-only, separate from the RC and installed reviews.
import { join } from "node:path";
import { homedir } from "node:os";
import { readFileSync } from "node:fs";
import { assignments, label, reveal, rate, forAlignment, adjudicate } from "./pilot/blind.mjs";
import { packet } from "./pilot/packet.mjs";
import { Ledger } from "./pilot/ledger.mjs";
import { loadCore } from "./pilot/core.mjs";
import { fixtures } from "./pilot/cases.mjs";
import { history } from "./pilot/history.mjs";
import { plan, report, replay, smoke, paired } from "./pilot/runner.mjs";

const args = process.argv.slice(2);
const stage = args[0] === "paired" ? args.shift() : "smoke";
const [action, consent, ...rest] = args;
const print = (value) => console.log(JSON.stringify(value, null, 2));
const input = () => JSON.parse(readFileSync(0, "utf8"));
const home = join(homedir(), ".local", "state", "revdoc-assessment-pilot");
async function main() {
  const pairedStage = stage === "paired";
  if (
    rest.length ||
    ![
      "plan",
      "run",
      "status",
      "stop",
      "report",
      ...(pairedStage
        ? ["checkpoint", "acknowledge", "audit", "prepare", "packet", "assignments", "label", "reveal", "rate", "alignment", "adjudicate"]
        : ["replay"]),
    ].includes(action) ||
    (["prepare", "run", "acknowledge"].includes(action) ? !/^[0-9a-f]{64}$/.test(consent ?? "") : consent !== undefined)
  )
    throw Error("Expected [paired] plan, run RECEIPT, status, stop, report, replay (smoke) or prepare RECEIPT (paired).");
  const db = new Ledger(home, "subscription");
  try {
    if (action === "stop") db.stop(stage);
    if (action === "report") return print(report(db, stage));
    if (["status", "stop"].includes(action)) return print(db.status(stage));
    if (action === "checkpoint") return print(db.checkpoint());
    if (action === "acknowledge") return print(db.acknowledge(consent));
    if (action === "packet") return print(packet(db, home));
    if (action === "assignments") return print(assignments(db));
    if (action === "reveal") return print(reveal(db));
    const core = await loadCore();
    if (action === "audit") {
      const { audit } = await import("./pilot/audit.mjs");
      return print(await audit(core, db, (await import("./pilot/seeds.mjs")).edits));
    }
    if (action === "label") {
      const { name, pin, reading } = input();
      label(core, db, name, pin, reading);
      return print({ sealed: name });
    }
    if (action === "rate") return print(rate(core, db, input()));
    if (action === "alignment") return print(forAlignment(core, db));
    if (action === "adjudicate") return print(adjudicate(core, db, input()));
    if (action === "replay") return print(replay(core, db));
    if (action === "plan") {
      const cases = pairedStage ? await history(core) : await fixtures(core);
      return print({ ...plan(stage, cases), usage: db.status(stage) });
    }
    print(await (pairedStage ? paired(core, db, consent, action) : smoke(core, db, consent)));
  } finally {
    db.close();
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
