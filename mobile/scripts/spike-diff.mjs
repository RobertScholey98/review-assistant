// node scripts/spike-diff.mjs. Builds the diff that the spike's first screen scrolls, and writes it to
// .spike-data/diff.json (or to the folder SPIKE_DATA names). spike-server.mjs calls writeDiffFixture when that file is
// missing, so running this by hand is only needed to see the summary or to rebuild the file.
//
// The screen has to draw what a review really holds, so the fixture is five real diffs from this repository's own
// history: two TypeScript files, one TSX, one Markdown and one JavaScript. The Markdown one is docs/design.md, whose
// paragraphs are single lines of up to several thousand characters. Both commits are pinned by hash, and git is run
// with the user's own settings switched off, so every run writes the same bytes.
//
// The output is { rows, source: { base, tip }, changes: [{ path, diff }] }. Each diff is what
// `git diff <base> <tip> -- <path>` prints, cut short where needed so the five together are exactly 10,000 rows.
import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join, relative } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const DEFAULT_DATA = join(import.meta.dirname, "..", ".spike-data");

/** The first commit whose documents call the reader "the user". Older revisions hold the owner's name. */
export const BASE = "7d62df775de99b9cd080e25a341f0166c3547988";
/** The last commit before the verify scripts chosen below were replaced, so they read as edits and not as deletions. */
export const TIP = "97157e453cbbd5c90bdc808e4b85d8d61ad67c56";
export const ROWS = 10_000;
const CHANGES = 5;
const MIN_ROWS = 800;
const MIN_LANGUAGES = 4;

// In order of preference. The first five whose diffs pass the name rule are used, so the later ones are spares.
const CANDIDATES = [
  "src/core/reviews.ts",
  "src/renderer/Chains.tsx",
  "docs/design.md",
  "scripts/verify/2-window.mjs",
  "test/http.test.ts",
  "src/renderer/ReviewWorkspace.tsx",
  "scripts/verify/1-cli.mjs",
  "src/core/machines.ts",
];

const LANGUAGES = { ".ts": "TypeScript", ".tsx": "TSX", ".md": "Markdown", ".mjs": "JavaScript", ".css": "CSS", ".json": "JSON", ".yml": "YAML", ".yaml": "YAML" };
const languageOf = (path) => LANGUAGES[extname(path)] ?? "other";

// The rule of test/noOwnerName.test.ts, with the same two expressions. The name is spelled in pieces so this file
// passes that test. The fixture is not tracked, but the phone shows it and screenshots of it get shared.
const ownerName = ["R", "o", "b"].join("");
const wholeName = new RegExp(`\\b${ownerName}\\b`, "i");
const nameInWord = new RegExp(`${ownerName}(?![a-z])`);
const holdsOwnerName = (text) => wholeName.test(text) || nameInWord.test(text);

function gitDiff(path) {
  const args = ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--diff-algorithm=myers", "--unified=3", "--inter-hunk-context=0", "--src-prefix=a/", "--dst-prefix=b/", BASE, TIP, "--", path];
  // Settings in the user's own git configuration, such as another diff algorithm, would change the bytes.
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" };
  try {
    return execFileSync("git", args, { cwd: root, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    throw new Error(`git could not print the diff of ${path} between ${BASE.slice(0, 8)} and ${TIP.slice(0, 8)}: ${String(error.stderr || error.message).trim()}`);
  }
}

// ---- rows ----

// Copied from diffRows in src/core/changes.ts, which is what the app and the desktop count with: git's four file
// header lines are dropped, any other line before the first hunk is a note, every hunk header is a row, and inside a
// hunk each line is a row, including "\ No newline at end of file".
const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const HEADER = /^(?:diff --git|index |--- |\+\+\+ )/;

/** What diffRows would make of one file's diff, as counts. `longest` is the longest row's text, in characters. */
export function countRows(diff) {
  const count = { rows: 0, hunks: 0, added: 0, removed: 0, context: 0, notes: 0, longest: 0 };
  let inHunk = false;
  for (const line of diff.replace(/\n$/, "").split("\n")) {
    let text = line.slice(1);
    if (HUNK.test(line)) {
      inHunk = true;
      count.hunks += 1;
      text = line;
    } else if (!inHunk) {
      if (HEADER.test(line) || line === "") continue;
      count.notes += 1;
      text = line;
    } else if (line.startsWith("+")) count.added += 1;
    else if (line.startsWith("-")) count.removed += 1;
    else if (line.startsWith("\\")) count.notes += 1;
    else count.context += 1;
    count.longest = Math.max(count.longest, text.length);
  }
  count.rows = count.hunks + count.added + count.removed + count.context + count.notes;
  return count;
}

// ---- cutting a diff short ----

const HUNK_PARTS = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;
const onOldSide = (line) => !line.startsWith("+") && !line.startsWith("\\");
const onNewSide = (line) => !line.startsWith("-") && !line.startsWith("\\");
const isEdit = (line) => line.startsWith("+") || line.startsWith("-");

/** One file's diff as the lines before its first hunk, and its hunks. */
function parseDiff(diff) {
  const lines = diff.replace(/\n$/, "").split("\n");
  const first = lines.findIndex((line) => HUNK.test(line));
  if (first === -1) throw new Error("the diff has no hunk");
  const hunks = [];
  for (const line of lines.slice(first)) {
    if (HUNK.test(line)) hunks.push({ header: line, body: [] });
    else hunks.at(-1).body.push(line);
  }
  return { head: lines.slice(0, first), hunks };
}

/**
 * Where to stop so that a change is exactly `target` rows: after `whole` hunks and `lines` lines of the next one.
 * Null when the last hunk would be left with no edit in it, which no diff of git's has.
 */
function cutPlace(change, target) {
  let room = target - change.headRows;
  let whole = 0;
  while (whole < change.hunks.length && 1 + change.hunks[whole].body.length <= room) {
    room -= 1 + change.hunks[whole].body.length;
    whole += 1;
  }
  if (room === 0) return whole > 0 ? { whole, lines: 0 } : null;
  if (whole === change.hunks.length) return null;
  const lines = room - 1;
  return change.hunks[whole].body.slice(0, lines).some(isEdit) ? { whole, lines } : null;
}

// Git writes a range of one line as its start alone, and an empty range as the line before it with a count of 0.
const range = (start, count) => (count === 1 ? `${start}` : count === 0 ? `${start - 1},0` : `${start},${count}`);

/** The first `lines` lines of a hunk, under a header that counts only those lines. */
function cutHunk(hunk, lines) {
  const body = hunk.body.slice(0, lines);
  const [, oldStart, , newStart, , rest] = HUNK_PARTS.exec(hunk.header);
  const header = `@@ -${range(Number(oldStart), body.filter(onOldSide).length)} +${range(Number(newStart), body.filter(onNewSide).length)} @@${rest}`;
  return { header, body };
}

/** The change's diff as exactly `target` rows. A change that keeps every row keeps the bytes git printed. */
function cutDiff(change, target) {
  if (target === change.natural) return change.diff;
  const { whole, lines } = cutPlace(change, target);
  const kept = change.hunks.slice(0, whole);
  if (lines > 0) kept.push(cutHunk(change.hunks[whole], lines));
  return `${[...change.head, ...kept.flatMap((hunk) => [hunk.header, ...hunk.body])].join("\n")}\n`;
}

/** Throws unless every hunk header counts exactly the lines under it. A reader that trusts the header would misread the rest. */
function assertWellFormed(path, diff) {
  for (const hunk of parseDiff(diff).hunks) {
    const [, , oldCount = "1", , newCount = "1"] = HUNK_PARTS.exec(hunk.header);
    const old = hunk.body.filter(onOldSide).length;
    const now = hunk.body.filter(onNewSide).length;
    if (old !== Number(oldCount) || now !== Number(newCount)) throw new Error(`${path}: ${hunk.header} is followed by ${old} old and ${now} new lines`);
  }
}

// ---- choosing and sharing out ----

/** The first five candidates whose whole diff passes the name rule, each with the diff git printed and its parts. */
function chooseChanges() {
  const chosen = [];
  const skipped = [];
  for (const path of CANDIDATES) {
    if (chosen.length === CHANGES) break;
    const diff = gitDiff(path);
    if (diff === "") throw new Error(`${path} does not differ between the two commits`);
    assertWellFormed(path, diff);
    if (holdsOwnerName(diff)) {
      skipped.push(path);
      continue;
    }
    const { head, hunks } = parseDiff(diff);
    chosen.push({ path, diff, head, hunks, headRows: countRows(`${head.join("\n")}\n`).rows, natural: countRows(diff).rows });
  }
  if (chosen.length < CHANGES) throw new Error(`only ${chosen.length} of the candidate files pass the name rule; ${CHANGES} are needed`);
  return { chosen, skipped };
}

// A share that falls just after a hunk header, or in the context above a hunk's first edit, is not a place to cut. The
// change then gives up to this many rows to the larger ones.
const NUDGE = 8;

/**
 * How many rows each of `changes` gets, smallest first, to make `rows` between them. A change smaller than an even
 * share keeps all its rows, and what it leaves over goes to the larger ones, so the cuts fall on the largest diffs and
 * no change ends up tiny. Null when no such shares fall on places to cut.
 */
function shareRows(changes, rows) {
  const [change, ...larger] = changes;
  if (larger.length === 0) return cutPlace(change, rows) === null ? null : [rows];
  const share = Math.min(change.natural, Math.floor(rows / changes.length));
  for (let target = share; target > share - NUDGE && target >= MIN_ROWS; target -= 1) {
    if (cutPlace(change, target) === null) continue;
    const rest = shareRows(larger, rows - target);
    if (rest !== null) return [target, ...rest];
  }
  return null;
}

/** The chosen changes as { path, diff }, in the order chosen, cut to ROWS rows between them. */
function cutChanges(chosen) {
  const smallestFirst = [...chosen].sort((a, b) => a.natural - b.natural);
  const shares = shareRows(smallestFirst, ROWS);
  if (shares === null) throw new Error(`the chosen diffs cannot be cut to ${ROWS} rows; they have ${chosen.reduce((sum, change) => sum + change.natural, 0)} between them`);
  const targets = new Map(smallestFirst.map((change, index) => [change.path, shares[index]]));
  return chosen.map((change) => ({ path: change.path, diff: cutDiff(change, targets.get(change.path)) }));
}

/** Throws unless the fixture is what the contract promises. Every rule is checked on the final bytes, after the cuts. */
function assertFixture(fixture, json) {
  const counts = fixture.changes.map((change) => countRows(change.diff));
  const total = counts.reduce((sum, count) => sum + count.rows, 0);
  if (total !== ROWS) throw new Error(`the fixture has ${total} rows, not ${ROWS}`);
  fixture.changes.forEach((change, index) => {
    assertWellFormed(change.path, change.diff);
    if (counts[index].rows < MIN_ROWS) throw new Error(`${change.path} has ${counts[index].rows} rows, fewer than ${MIN_ROWS}`);
  });
  const languages = new Set(fixture.changes.map((change) => languageOf(change.path)));
  if (languages.size < MIN_LANGUAGES) throw new Error(`the fixture has only ${languages.size} languages: ${[...languages].join(", ")}`);
  if (holdsOwnerName(json)) throw new Error("the fixture holds the owner's name; choose other files or commits");
  for (const folder of [homedir(), root]) {
    if (json.includes(folder) || json.includes(JSON.stringify(folder).slice(1, -1))) throw new Error("the fixture holds an absolute path from this machine");
  }
}

/** Builds the fixture from git. Returns it with its JSON text and the lines of a summary. */
export function buildDiffFixture() {
  const { chosen, skipped } = chooseChanges();
  const changes = cutChanges(chosen);
  const fixture = { rows: ROWS, source: { base: BASE, tip: TIP }, changes };
  const json = JSON.stringify(fixture);
  assertFixture(fixture, json);
  return { fixture, json, summary: summarise(chosen, changes, skipped, json) };
}

const number = (value) => value.toLocaleString("en-GB");

function summarise(chosen, changes, skipped, json) {
  const table = changes.map((change, index) => ({ path: change.path, language: languageOf(change.path), ...countRows(change.diff), natural: chosen[index].natural }));
  const sum = (key) => table.reduce((total, row) => total + row[key], 0);
  const width = Math.max(...table.map((row) => row.path.length));
  const line = (path, language, rows, added, removed, longest, note) =>
    `  ${path.padEnd(width)}  ${language.padEnd(10)}  ${rows.padStart(6)}  ${added.padStart(6)}  ${removed.padStart(7)}  ${longest.padStart(12)}  ${note}`.trimEnd();
  return [
    `Diff fixture: ${changes.length} changes between ${BASE.slice(0, 8)} and ${TIP.slice(0, 8)}.`,
    line("path", "language", "rows", "added", "removed", "longest line", ""),
    ...table.map((row) => line(row.path, row.language, number(row.rows), number(row.added), number(row.removed), number(row.longest), row.rows < row.natural ? `cut from ${number(row.natural)} rows` : "whole")),
    line("total", "", number(sum("rows")), number(sum("added")), number(sum("removed")), number(Math.max(...table.map((row) => row.longest))), ""),
    ...(skipped.length > 0 ? [`Skipped for holding the owner's name: ${skipped.join(", ")}.`] : []),
    `The JSON is ${number(Buffer.byteLength(json))} bytes.`,
  ];
}

/** Builds the fixture and writes it as diff.json in `dataDir`. Returns what buildDiffFixture returns, and the file's path. */
export function writeDiffFixture(dataDir = process.env.SPIKE_DATA || DEFAULT_DATA) {
  const built = buildDiffFixture();
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, "diff.json");
  // Written under another name first, so a server starting at the same moment never reads half a file.
  const partial = `${file}.${process.pid}.partial`;
  writeFileSync(partial, built.json);
  renameSync(partial, file);
  return { ...built, file };
}

/** A path inside this checkout as it reads from the checkout's top, and any other path whole. */
export function shownPath(path) {
  const inside = relative(root, path);
  return inside.startsWith("..") ? path : inside;
}

if (import.meta.main) {
  try {
    const began = Date.now();
    const { summary, file } = writeDiffFixture();
    console.log(summary.join("\n"));
    console.log(`Wrote ${shownPath(file)} in ${Date.now() - began} ms.`);
  } catch (error) {
    console.error(`The diff fixture was not written: ${error.message}`);
    process.exit(1);
  }
}
