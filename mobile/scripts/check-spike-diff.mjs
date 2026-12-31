// node scripts/check-spike-diff.mjs [--fixture <file>]
//
// Checks the parts of the diff screen that need no phone: the row builder against the desktop's own `diffRows`, the
// copy of the highlighter against the desktop's source, the queue that colours chunks, and the frame arithmetic.
// It prints one line for each check and exits with 1 when any fails. It needs the fixture, which spike-server.mjs
// writes the first time it starts.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const mobile = join(import.meta.dirname, "..");
const repository = join(mobile, "..");
const option = (name) => {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
};
const fixturePath = option("--fixture") ?? join(process.env.SPIKE_DATA ?? join(mobile, ".spike-data"), "diff.json");
if (!existsSync(fixturePath)) {
  console.log(`No fixture at ${fixturePath}. Start spike-server.mjs once to write it.`);
  process.exit(2);
}
const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));

const { buildList, diffRows, CHUNK_ROWS } = await import("../spike/diff/rows.ts");
const { diffTokens, MAX_LINES } = await import("../spike/diff/syntax.ts");
const { createHighlighter } = await import("../spike/diff/highlighter.ts");
const { summariseAnswers, summariseGaps } = await import("../spike/diff/frames.ts");
const desktop = await import("../../src/core/changes.ts");

let failed = 0;
async function check(name, run) {
  try {
    const note = await run();
    console.log(`ok    ${name}${note ? `: ${note}` : ""}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}: ${error instanceof Error ? error.message : error}`);
  }
}

await check("diffRows is the desktop's", () => {
  let rows = 0;
  for (const change of fixture.changes) {
    const mine = diffRows(change.diff);
    assert.deepEqual(mine, desktop.diffRows(change.diff), change.path);
    rows += mine.length;
  }
  assert.equal(rows, fixture.rows);
  return `${rows} rows in ${fixture.changes.length} changes`;
});

await check("tokenize and diffTokens are the desktop's", () => {
  // The desktop's module cannot be loaded here, because the phone's folder has its own packages. The two files must
  // read the same from `tokenize` to the end, and both must pin the same versions of the two libraries.
  const from = (text) => text.slice(text.indexOf("export function tokenize"));
  assert.equal(from(readFileSync(join(mobile, "spike/diff/syntax.ts"), "utf8")), from(readFileSync(join(repository, "src/renderer/inspection/syntax.ts"), "utf8")));
  const theirs = JSON.parse(readFileSync(join(repository, "package.json"), "utf8"));
  const ours = JSON.parse(readFileSync(join(mobile, "package.json"), "utf8"));
  const version = (manifest, name) => manifest.dependencies?.[name] ?? manifest.devDependencies?.[name];
  for (const name of ["lowlight", "highlight.js"]) assert.equal(version(ours, name), version(theirs, name), name);
  return `lowlight ${version(ours, "lowlight")}, highlight.js ${version(ours, "highlight.js")}`;
});

const list = buildList(fixture);

await check("the list holds every row once, under a header for each change", () => {
  assert.equal(list.rowCount, fixture.rows);
  assert.equal(list.items.length, fixture.rows + fixture.changes.length);
  assert.equal(list.headerIndices.length, fixture.changes.length);
  list.items.forEach((item, index) => assert.equal(item.index, index));
  assert.equal(new Set(list.items.map((item) => item.key)).size, list.items.length, "keys are unique");
  list.headerIndices.forEach((index, change) => {
    const header = list.items[index];
    assert.equal(header.kind, "header");
    assert.equal(header.change, change + 1);
    const lines = fixture.changes[change].diff.split("\n").filter((line) => !/^(?:diff --git|index |--- |\+\+\+ )/.test(line));
    assert.equal(header.added, lines.filter((line) => line.startsWith("+")).length, `${header.path} added`);
    assert.equal(header.removed, lines.filter((line) => line.startsWith("-")).length, `${header.path} removed`);
  });
  const kinds = { header: 0, hunk: 0, line: 0 };
  for (const item of list.items) kinds[item.kind] += 1;
  return `${kinds.line} lines, ${kinds.hunk} hunk and note rows, ${kinds.header} headers`;
});

await check("every line knows its chunk, and no chunk is too long", () => {
  for (const item of list.items) {
    if (item.kind !== "line") continue;
    assert.equal(list.chunks[item.chunk].rows[item.slot], item.row);
    assert.equal(item.gutter.length, list.gutterChars);
  }
  const longest = Math.max(...list.chunks.map((chunk) => chunk.rows.length));
  assert.ok(longest <= CHUNK_ROWS && longest <= MAX_LINES);
  assert.ok(buildList(fixture, 50).chunks.every((chunk) => chunk.rows.length <= 50));
  return `${list.chunks.length} chunks, the longest ${longest} rows, gutter ${list.gutterChars} characters`;
});

await check("the queue colours what is asked for and skips what has left", async () => {
  const highlighter = createHighlighter(list.chunks, true);
  let told = 0;
  const leave = [];
  for (let chunk = 0; chunk < 40; chunk++) leave.push(highlighter.subscribe(chunk, () => { told += 1; }));
  leave[38]();
  leave[39]();
  await new Promise((resolve) => highlighter.onSettled(resolve));
  const stats = highlighter.stats();
  assert.equal(stats.tokenised, 38);
  assert.equal(stats.skipped, 2);
  assert.equal(told, 38);
  const first = list.items.find((item) => item.kind === "line" && item.row.text.includes("import"));
  const tokens = highlighter.tokensFor(first.chunk, first.slot);
  assert.deepEqual(tokens, diffTokens(list.chunks[first.chunk].path, list.chunks[first.chunk].rows).get(first.row));
  assert.equal(highlighter.tokensFor(first.chunk, first.slot), tokens, "the same array on every call");
  highlighter.setEnabled(false);
  assert.equal(highlighter.tokensFor(first.chunk, first.slot), undefined);
  assert.equal(told, 76, "rows are told when colour goes off");
  highlighter.setEnabled(true);
  assert.equal(highlighter.tokensFor(first.chunk, first.slot), tokens);
  highlighter.dispose();
  return `38 chunks in ${stats.totalMs} ms, the slowest ${stats.worstMs} ms`;
});

await check("every chunk can be coloured", async () => {
  const highlighter = createHighlighter(list.chunks, true);
  for (let chunk = 0; chunk < list.chunks.length; chunk++) highlighter.subscribe(chunk, () => {});
  await new Promise((resolve) => highlighter.onSettled(resolve));
  const stats = highlighter.stats();
  assert.equal(stats.tokenised, list.chunks.length);
  let coloured = 0;
  let lines = 0;
  list.chunks.forEach((chunk, c) => chunk.rows.forEach((_, slot) => {
    lines += 1;
    if (highlighter.tokensFor(c, slot) !== undefined) coloured += 1;
  }));
  highlighter.dispose();
  return `${coloured} of ${lines} lines have colours, ${stats.totalMs} ms in all, the slowest chunk ${stats.worstMs} ms (${stats.worstRows} rows)`;
});

await check("frames are counted against the display's interval", () => {
  const at60 = summariseGaps([16.7, 16.6, 16.7, 33.4, 16.7, 16.7, 100, 16.6, 16.7]);
  assert.deepEqual([at60.frames, at60.lateGaps, at60.dropped, at60.longestMs, at60.intervalMs], [9, 2, 6, 100, 16.7]);
  const at120 = summariseGaps([8.3, 8.4, 8.3, 8.3, 25, 8.3, 8.3, 8.4, 8.3]);
  assert.deepEqual([at120.lateGaps, at120.dropped, at120.intervalMs], [1, 2, 8.3]);
  // A JavaScript thread that manages every other frame has a median of two intervals. Given the display's own
  // interval it must still count one frame dropped in each gap.
  const busy = summariseGaps([33.3, 33.4, 33.3, 33.3], 16.67);
  assert.deepEqual([busy.lateGaps, busy.dropped, busy.medianMs], [4, 4, 33.3]);
  assert.equal(summariseGaps([]).frames, 0);
  // A thread that was busy for 150 ms answers the nine messages that queued up all at once. They are one frame, and
  // the 150 ms is one gap, not nine short ones.
  const answers = summariseAnswers([0, 16.7, 33.4, 183.4, 183.5, 183.6, 183.7, 183.8, 183.9, 184, 184.1, 184.2, 200.1], 16.67);
  assert.deepEqual([answers.frames, answers.longestMs, answers.lateGaps, answers.dropped], [4, 150, 1, 8]);
  assert.equal(summariseAnswers([5], 16.67).frames, 0);
  return "60 Hz, 120 Hz, a thread slower than the display, and answers that arrive in a burst";
});

process.exit(failed > 0 ? 1 : 0);
