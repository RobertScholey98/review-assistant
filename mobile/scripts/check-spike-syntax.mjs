// node scripts/check-spike-syntax.mjs [--compare] [--fixture <file>] [--measurements <file>]
//
// Runs the highlighter self-test (spike/diff/selftest.ts) under Node and prints a digest for each grammar and for each
// change of the diff fixture. The app runs the same module under Hermes and sends its digests to the test server.
//
// With --compare it reads what the app sent (.spike-data/measurements.jsonl), takes the latest self-test from a
// development build and the latest from a release build, and says for each whether every digest equals Node's. It
// exits with 1 when a digest differs or a grammar failed on the phone, and with 2 when there was nothing to compare.
//
// Node runs the TypeScript modules directly, which is why they use only syntax that can be erased. Node also prints a
// warning that mobile/package.json names no module type. It is harmless.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const { combinedDigest, compareSelfTests, runSelfTest } = await import("../spike/diff/selftest.ts");

const data = process.env.SPIKE_DATA ?? join(import.meta.dirname, "..", ".spike-data");
const option = (name) => {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
};
const fixturePath = option("--fixture") ?? join(data, "diff.json");
const measurementsPath = option("--measurements") ?? join(data, "measurements.jsonl");
const compare = process.argv.includes("--compare");

let fixture = null;
if (existsSync(fixturePath)) {
  fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
} else {
  console.log(`No fixture at ${fixturePath}, so only the grammars are checked. Start spike-server.mjs once to write it.`);
}

const node = runSelfTest(fixture);
const nodeVersion = `Node ${process.versions.node} (V8 ${process.versions.v8})`;

console.log(`Highlighter self-test under ${nodeVersion}, ${node.ms} ms`);
console.log("");
console.log("Grammars");
for (const entry of node.languages) {
  console.log(`  ${entry.name.padEnd(14)} ${entry.digest}  ${String(entry.nodes).padStart(5)} nodes  ${entry.ms.toFixed(2).padStart(7)} ms`);
}
console.log("");
console.log("Changes");
for (const entry of node.changes) {
  console.log(`  ${entry.digest}  ${String(entry.rows).padStart(4)} rows  ${String(entry.tokens).padStart(5)} tokens  ${entry.ms.toFixed(2).padStart(7)} ms  ${entry.path}`);
}
if (node.changes.length === 0) console.log("  none");
console.log("");
for (const failure of node.failures) console.log(`FAILED under Node: ${failure.where}: ${failure.message}`);
console.log(`Combined digest: ${combinedDigest(node)}`);

let exit = node.failures.length > 0 ? 1 : 0;

if (compare) {
  console.log("");
  if (!existsSync(measurementsPath)) {
    console.log(`Nothing to compare: ${measurementsPath} does not exist. Run the self-test in the app first.`);
    process.exit(2);
  }

  /** The latest self-test the app reported for each kind of build. */
  const latest = { true: null, false: null };
  for (const line of readFileSync(measurementsPath, "utf8").split("\n")) {
    const start = line.indexOf("{");
    if (start < 0) continue;
    let entry;
    try {
      entry = JSON.parse(line.slice(start));
    } catch {
      continue;
    }
    if (entry.screen !== "diff" || entry.name !== "highlight-selftest" || typeof entry.dev !== "boolean") continue;
    if (!Array.isArray(entry.languages) || !Array.isArray(entry.changes) || !Array.isArray(entry.failures)) continue;
    latest[String(entry.dev)] = entry;
  }

  let compared = 0;
  for (const [dev, label] of [["true", "development build (dev: true)"], ["false", "release build (dev: false)"]]) {
    const theirs = latest[dev];
    if (theirs === null) {
      console.log(`${label}: no self-test reported yet.`);
      continue;
    }
    compared += 1;
    const when = typeof theirs.at === "number" ? new Date(theirs.at).toISOString() : "unknown time";
    const result = compareSelfTests(node, theirs);
    const counts = `${theirs.languages.length} grammars, ${theirs.changes.length} changes`;
    if (result.same) {
      console.log(`${label}: SAME as Node. ${counts}, combined digest ${theirs.combined ?? combinedDigest(theirs)}, engine ${theirs.engine}, reported ${when}.`);
      continue;
    }
    exit = 1;
    console.log(`${label}: DIFFERENT from Node. ${counts}, engine ${theirs.engine}, reported ${when}.`);
    for (const name of result.differing) console.log(`  differs: ${name}`);
    for (const name of result.missing) console.log(`  missing from the app's report: ${name}`);
  }
  if (compared === 0) {
    console.log("Nothing to compare: the app has not reported a self-test.");
    process.exit(2);
  }
}

process.exit(exit);
