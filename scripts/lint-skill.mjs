// Checks the use-review skill against the code it describes: npm run lint:skill
//   - its frontmatter and its links
//   - every `review` command and flag it names is in `review --help`
//   - every issue and failure code the server can send has a row in the loop reference, and no row names a code that is gone
//   - its voice reference lists the validator's banned words and limits exactly, and keeps to its own rules
//   - its worked example is a working copy the server's own validator accepts, draws no warning a commit of it as new would draw, and places every item in its reading order, and has a PR description
//   - no part of it, or of start-review, hands work to a subagent, and a round is worked by one writer
//   - it gives a reading-order group's why the validator's word limit
//   - the writer recognises generation and round messages, and the caller uses handoff
//   - retired author attachment, dive and discussion commands stay out of the writer instructions
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL = "use-review";
const skill = join(repo, "skills", SKILL);
const failures = [];
const expect = (ok, msg) => {
  if (!ok) failures.push(msg);
};
const shown = (file) => relative(repo, file).split(sep).join("/");

// ---- frontmatter ----

const skillMd = readFileSync(join(skill, "SKILL.md"), "utf8").replaceAll("\r\n", "\n");
const front = skillMd.match(/^---\n([\s\S]*?)\n---\n/);
expect(front, "SKILL.md has frontmatter");
const name = front?.[1].match(/^name: (.+)$/m)?.[1];
const description = front?.[1].match(/^description: (.+)$/m)?.[1];
expect(name === SKILL, `name is ${SKILL}, got ${name}`);
expect(description && description.length <= 1024, `description present and <= 1024 chars (${description?.length})`);
expect(description?.includes("`[review]`"), "the description triggers on the `[review]` marker");
console.log(`SKILL.md ${skillMd.split("\n").length} lines, description ${description?.length} chars`);

const files = [];
const walk = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else files.push(p);
  }
};
walk(skill);
const mdFiles = files.filter((f) => f.endsWith(".md"));
const read = (file) => readFileSync(file, "utf8").replaceAll("\r\n", "\n");

const yaml = join(skill, "agents", "openai.yaml");
expect(existsSync(yaml) && read(yaml).includes(`$${SKILL}`), `agents/openai.yaml names $${SKILL}`);

// ---- links, and the user's dashes ----

for (const file of mdFiles) {
  const text = read(file);
  for (const [, target] of text.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
    if (/^https?:/.test(target)) continue;
    expect(existsSync(resolve(dirname(file), target)), `${shown(file)}: link ${target} resolves`);
  }
  // A link to a heading in another file names a heading that file has.
  for (const [, target, anchor] of text.matchAll(/\]\(([^)#]+)#([^)]+)\)/g)) {
    const other = resolve(dirname(file), target);
    if (!existsSync(other) || !other.endsWith(".md")) continue;
    const slugs = [...read(other).matchAll(/^#{1,6} (.+)$/gm)].map((m) => m[1].toLowerCase().replace(/[^a-z0-9 -]/g, "").trim().replaceAll(" ", "-"));
    expect(slugs.includes(anchor), `${shown(file)}: ${target} has a heading for #${anchor}`);
  }
}
for (const file of files.filter((f) => /\.(md|json|yaml)$/.test(f))) {
  const dash = /[\u2013\u2014]/.exec(read(file));
  expect(dash === null, `${shown(file)} has an em or en dash; use a full stop or a comma`);
}

// ---- the CLI the skill names ----

// review --help runs the built CLI, which npm test doesn't build.
execFileSync(process.execPath, [join(repo, "scripts", "build.mjs"), "cli"], { stdio: "inherit" });
const help = spawnSync(process.execPath, [join(repo, "bin", "review.mjs"), "--help"], { encoding: "utf8" });
expect(help.status === 0, `review --help exits 0, got ${help.status}`);
const allowed = new Map();
let current = null;
for (const line of help.stdout.split(/\r?\n/)) {
  const command = /^\s+review\s+([a-z]+)\b(.*)$/.exec(line);
  // A command's flags may run on to indented lines under it.
  if (command !== null) current = allowed.get(command[1]) ?? allowed.set(command[1], new Set(["--json"])).get(command[1]);
  else if (!/^\s+\S/.test(line)) current = null;
  if (current !== null) for (const [flag] of line.matchAll(/--[a-z][a-z-]*/g)) current.add(flag);
}
console.log("CLI commands:", [...allowed.keys()].join(", "));
expect(allowed.size > 0, "review --help lists its commands as indented `review <command>` lines");

const used = new Map();
const commands = [...allowed.keys()].join("|") || "new|list|context|pull|validate|commit|remove|import";
for (const file of [...mdFiles, join(repo, "skills/start-review/SKILL.md")]) {
  for (const m of read(file).matchAll(new RegExp("\\breview (" + commands + ")\\b([^\\n`]*)", "g"))) {
    if (!used.has(m[1])) used.set(m[1], new Set());
    for (const [flag] of m[2].matchAll(/--[a-z][a-z-]*/g)) used.get(m[1]).add(flag);
  }
}
for (const [command, flags] of used) {
  for (const flag of flags) expect(allowed.get(command)?.has(flag), `flag ${flag} on review ${command} is in review --help`);
  console.log(`review ${command} ${[...flags].join(" ")}`);
}
for (const command of ["handoff", "list", "context", "pull", "validate", "commit", "remove", "reply"]) {
  expect(allowed.has(command), `review ${command} is in review --help`);
  expect(used.has(command), `the skill says how to use review ${command}`);
}

// ---- the codes the server sends ----

const types = read(join(repo, "src", "core", "types.ts"));
const union = (typeName) => {
  const body = new RegExp(`export type ${typeName} =([\\s\\S]*?);\\n`).exec(types)?.[1] ?? "";
  return [...body.matchAll(/\| "([a-z_]+)"/g)].map((m) => m[1]);
};
const issueCodes = union("IssueCode");
const failureCodes = union("FailureCode");
expect(issueCodes.length > 0 && failureCodes.length > 0, "src/core/types.ts has the IssueCode and FailureCode unions");
const loop = read(join(skill, "references", "review-loop.md"));
const rows = [...loop.matchAll(/^\| `([a-z_]+)` \|/gm)].map((m) => m[1]);
const freshness = ["current", "pending", "behind", "unknown"];
for (const code of issueCodes) expect(rows.includes(code), `review-loop.md has a row for the ${code} issue`);
for (const code of rows) {
  expect(issueCodes.includes(code) || failureCodes.includes(code) || freshness.includes(code), `review-loop.md's row \`${code}\` is a code src/core/types.ts still has`);
}

// ---- the validator, bundled as the server runs it ----

const bundles = join(repo, "dist", "lint-skill");
mkdirSync(bundles, { recursive: true });
await build({
  entryPoints: ["workingCopy", "voice", "machines", "conversation"].map((name) => join(repo, "src", "core", `${name}.ts`)),
  outdir: bundles,
  outExtension: { ".js": ".mjs" },
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  logLevel: "error",
});
const bundled = (name) => import(`${pathToFileURL(join(bundles, `${name}.mjs`)).href}?${Date.now()}`);
const { parseWorkingCopy, guideIssues, parseDive, itemChecks } = await bundled("workingCopy");
const { BANNED_WORDS, LIMITS, WHY_WORDS, styleFindings, diveIssues } = await bundled("voice");
const { formatThreadMessage, formatRoundMessage } = await bundled("machines");
const { WORDS_MAX } = await bundled("conversation");

// ---- the voice reference ----

/** Each key of the validator's LIMITS: the field its row in voice.md names, and the unit the row counts in. */
const LIMIT_ROWS = {
  title: { field: "title", unit: "characters" },
  summarySentences: { field: "summary", unit: "sentences" },
  whySentences: { field: "why", unit: "sentences" },
  open: { field: "open", unit: "questions" },
  excerpts: { field: "excerpts", unit: "excerpts" },
  sections: { field: "sections", unit: "sections" },
  prTitle: { field: "pr.title", unit: "characters" },
  prBodyWords: { field: "pr.body", unit: "words" },
};

const voiceFile = join(skill, "references", "voice.md");
expect(existsSync(voiceFile), "references/voice.md is there");
expect(Array.isArray(BANNED_WORDS) && typeof styleFindings === "function" && LIMITS !== undefined, "src/core/voice.ts exports BANNED_WORDS, LIMITS and styleFindings");
if (existsSync(voiceFile) && Array.isArray(BANNED_WORDS) && typeof styleFindings === "function" && LIMITS !== undefined) {
  const voice = read(voiceFile);
  const block = /^```banned-words\n([\s\S]*?)\n```$/m.exec(voice);
  expect(block !== null, "voice.md lists the banned words in one fenced block marked banned-words");
  const listed = (block?.[1] ?? "").split(/[\s,]+/).filter(Boolean);
  const missing = BANNED_WORDS.filter((word) => !listed.includes(word));
  const extra = listed.filter((word) => !BANNED_WORDS.includes(word));
  expect(missing.length === 0, `voice.md lists every banned word of src/core/voice.ts; it lacks ${missing.join(", ")}`);
  expect(extra.length === 0, `voice.md lists only the banned words of src/core/voice.ts; it adds ${extra.join(", ")}`);
  expect(new Set(listed).size === listed.length, "voice.md lists each banned word once");

  // The table has one row for each key of LIMITS, in its order, and a row's whole text is checked: the field, the
  // number and the unit. A key with no entry in LIMIT_ROWS fails, so a new limit can't go untaught.
  const table = /^\| Field \| Limit \|\n\|[-|]+\|\n((?:\|.*\n)*)/m.exec(voice);
  expect(table !== null, "voice.md has a table of limits headed | Field | Limit |");
  const rows = (table?.[1] ?? "").split("\n").filter(Boolean);
  const expected = Object.entries(LIMITS).map(([key, limit]) => {
    const row = LIMIT_ROWS[key];
    expect(row !== undefined, `scripts/lint-skill.mjs names the field and the unit of LIMITS.${key} in LIMIT_ROWS`);
    return row === undefined ? `| \`${key}\` | ${limit} |` : `| \`${row.field}\` | ${limit} ${row.unit} |`;
  });
  expect(JSON.stringify(rows) === JSON.stringify(expected), `voice.md's table of limits has the rows\n  ${expected.join("\n  ")}\ngot\n  ${rows.join("\n  ")}`);

  // Its own prose keeps to the rules it gives. The fenced list of banned words is the one place they may stand.
  const prose = voice.replace(/^```[\s\S]*?^```$/gm, "");
  for (const text of prose.split("\n")) {
    for (const finding of styleFindings(text)) expect(false, `${shown(voiceFile)}: its own prose breaks a rule: ${finding.message} in "${text.slice(0, 60)}"`);
  }
  console.log(`voice.md: ${listed.length} banned words, limits ${rows.map((row) => row.replace(/^\| `(.+)` \| (.+) \|$/, "$1 $2")).join(", ")}`);
}

// ---- one writer ----

// Each mention of a subagent must be in a sentence that refuses one. A list of things to start can't slip in beside it.
for (const file of [...mdFiles, join(repo, "skills", "start-review", "SKILL.md")]) {
  for (const sentence of read(file).split(/(?<=[.:])\s/)) {
    if (/\bsub-?agents?\b/i.test(sentence)) expect(/\b(?:start )?no subagent\b/.test(sentence), `${shown(file)} tells the agent to start a subagent: "${sentence.trim().slice(0, 100)}"`);
  }
}
const round = /\n## Answer a round\n([\s\S]*?)\n## /.exec(skillMd)?.[1] ?? "";
expect(round.includes("only writer") && round.includes("one at a time"), "SKILL.md's Answer a round works through its groups one at a time with one writer");

// ---- the reading order ----

expect(Number.isInteger(WHY_WORDS), "src/core/voice.ts exports WHY_WORDS");
for (const file of mdFiles) {
  for (const [, words] of read(file).matchAll(/at most (\d+) words/g)) {
    expect(Number(words) === WHY_WORDS, `${shown(file)} gives a why at most ${WHY_WORDS} words, got ${words}`);
  }
}
const whyLimit = (name) => read(join(skill, "references", name)).includes(`at most ${WHY_WORDS} words`);
expect(whyLimit("writing-a-review.md") && whyLimit("review-loop.md"), `writing-a-review.md and review-loop.md each say a why is at most ${WHY_WORDS} words`);

// ---- the worked example ----

const example = join(skill, "references", "example");
expect(typeof parseWorkingCopy === "function", "src/core/workingCopy.ts exports parseWorkingCopy");
if (typeof parseWorkingCopy === "function") {
  const copy = {};
  for (const file of files.filter((f) => f.startsWith(example + sep))) {
    const path = relative(example, file).split(sep).join("/");
    copy[path] = /\.(json|md)$/.test(path) ? { text: read(file) } : { blob: createHash("sha256").update(readFileSync(file)).digest("hex") };
  }
  const parsed = parseWorkingCopy(copy, null);
  const line = (i) => `${i.file ?? "the example"}${i.pointer ? `#${i.pointer}` : ""}: ${i.code}: ${i.message}`;
  expect(parsed.ok, `the worked example is a valid working copy${parsed.ok ? "" : `:\n  ${parsed.issues.map(line).join("\n  ")}`}`);
  if (parsed.ok) {
    // A commit asks a new item for its evidence, which a parse alone doesn't check.
    const warnings = [...parsed.value.warnings, ...parsed.value.items.flatMap((item) => itemChecks(item.content, `items/${item.id}/item.json`, true))];
    expect(warnings.length === 0, `the worked example draws no warning:\n  ${warnings.map(line).join("\n  ")}`);
    // The server checks a reading order against the review's items, which a parse alone doesn't know.
    const ids = parsed.value.items.map((i) => i.id);
    const placed = (parsed.value.path ?? []).flatMap((group) => group.items);
    expect(parsed.value.path !== null && parsed.value.path.length > 0, "the worked example has a reading order");
    expect(ids.every((id) => placed.includes(id)), `the worked example's reading order places every item; it leaves out ${ids.filter((id) => !placed.includes(id)).join(", ")}`);
    expect(placed.every((id) => ids.includes(id)), `the worked example's reading order names only its own items; it adds ${placed.filter((id) => !ids.includes(id)).join(", ")}`);
    expect(parsed.value.pr !== null, "the worked example has a PR description");
    expect(parsed.value.guide !== null, "the worked example has a guide");
    const linked = guideIssues(parsed.value.guide ?? { purpose: "" }, new Set(ids), new Set(parsed.value.items.flatMap((item) => item.content.files)));
    expect(linked.length === 0, `the worked example's guide names only its own items and files:\n  ${linked.map(line).join("\n  ")}`);
    console.log(`example: ${parsed.value.items.length} item, ${parsed.value.chapters.length} chapter, ${parsed.value.blobs.length} images`);
  }
}

// ---- writer commands and routing ----

for (const file of mdFiles) {
  expect(!/\breview (new|ask|dive)\b|t3_thread_organize/.test(read(file)), `${shown(file)} directs the writer to a retired command`);
}
expect(read(join(repo, "skills/start-review/SKILL.md")).includes("review handoff --title"), "start-review uses handoff");
expect(loop.includes(`\`review reply\` takes a reply of ${WORDS_MAX.toLocaleString("en-GB")} characters at the most`), "review reply limit matches the server");

const ordinal = { review: "<id>", round: "<n>", cli: null, home: null };
const firstLine = message => {
  const line = message.split("\n")[0];
  const prefix = "[review] review <id> ";
  expect(line.startsWith(prefix), `writer message starts with ${prefix}`);
  return line.slice(prefix.length);
};
const generation = firstLine(formatThreadMessage({ ...ordinal, thread: "<n>", scope: { kind: "review", purpose: "generate" }, message: "" }));
const rounds = [
  formatRoundMessage({ ...ordinal, kind: "changes", chains: 2 }),
  formatRoundMessage({ ...ordinal, kind: "sync", behind: 1, uncovered: 1 }),
  formatRoundMessage({ ...ordinal, kind: "tighten", items: 1, hasPath: false }),
].map(firstLine);
for (const ending of [generation, ...rounds]) {
  expect(skillMd.includes("`" + ending + "`"), `SKILL.md routes ${ending}`);
}
const rowsOfRounds = [...loop.matchAll(/^\| `(· round [^`]+)` \|/gm)].map(m => m[1]);
expect(JSON.stringify(rowsOfRounds) === JSON.stringify(rounds), "review-loop.md lists the current round messages");
for (const [, section] of skillMd.matchAll(/follow \*\*([^*]+)\*\*/g)) {
  expect(skillMd.includes("\n## " + section + "\n"), `SKILL.md has a section for ${section}`);
}

// The worked dive sits outside references/example/, which is read whole as a working copy.
const diveFile = join(repo, "test/fixtures/example-dive.json");
expect(existsSync(diveFile), "the archived explanation fixture is available");
if (existsSync(diveFile) && typeof parseDive === "function" && typeof diveIssues === "function") {
  const parsed = parseDive(read(diveFile));
  const line = (i) => `${i.file ?? "the worked dive"}${i.pointer ? `#${i.pointer}` : ""}: ${i.code}: ${i.message}`;
  expect(parsed.ok, `the worked dive is a dive.json the server reads${parsed.ok ? "" : `:\n  ${parsed.issues.map(line).join("\n  ")}`}`);
  if (parsed.ok) {
    const warnings = diveIssues(parsed.content, "dive.json");
    expect(warnings.length === 0, `the worked dive draws no warning:\n  ${warnings.map(line).join("\n  ")}`);
    console.log(`worked dive: "${parsed.content.topic}", ${parsed.content.snippets.length} snippet`);
  }
}

if (failures.length) {
  console.error("FAILED\n" + failures.join("\n"));
  process.exit(1);
}
console.log("VERIFIED");
