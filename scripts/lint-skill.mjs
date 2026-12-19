// Checks the use-review skill against the code it describes: npm run lint:skill
//   - its frontmatter and its links
//   - every `review` command and flag it names is in `review --help`
//   - every issue and failure code the server can send has a row in the loop reference, and no row names a code that is gone
//   - its voice reference lists the validator's banned words and limits exactly, and keeps to its own rules
//   - its worked example is a working copy the server's own validator accepts, draws no warning a commit of it as new would draw, and places every item in its reading order, and has a PR description
//   - no part of it, or of start-review, hands work to a subagent, and a round is worked by one writer
//   - it gives a reading-order group's why the validator's word limit
//   - its dive limits and its table of sections are the validator's, and its worked dive lands with no warning
//   - the limits it gives `review ask` and `review reply` and the caps it gives dive.json are the server's
//   - it names every first line the app sends a dive's thread, a chain's Ask thread or its disposable thread, and the first line of each kind of round
//   - each branch its list sends a turn to is a section, and a later turn in a disposable thread has a branch of its own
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
for (const file of mdFiles) {
  for (const m of read(file).matchAll(new RegExp("\\breview (" + commands + ")\\b([^\\n`]*)", "g"))) {
    if (!used.has(m[1])) used.set(m[1], new Set());
    for (const [flag] of m[2].matchAll(/--[a-z][a-z-]*/g)) used.get(m[1]).add(flag);
  }
}
for (const [command, flags] of used) {
  for (const flag of flags) expect(allowed.get(command)?.has(flag), `flag ${flag} on review ${command} is in review --help`);
  console.log(`review ${command} ${[...flags].join(" ")}`);
}
for (const command of ["new", "list", "context", "pull", "validate", "commit", "remove", "ask", "dive", "reply"]) {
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
  entryPoints: ["workingCopy", "voice", "types", "machines", "dives"].map((name) => join(repo, "src", "core", `${name}.ts`)),
  outdir: bundles,
  outExtension: { ".js": ".mjs" },
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  logLevel: "error",
});
const bundled = (name) => import(`${pathToFileURL(join(bundles, `${name}.mjs`)).href}?${Date.now()}`);
const { parseWorkingCopy, guideIssues, parseDive, itemChecks, DIVE_MAX } = await bundled("workingCopy");
const { BANNED_WORDS, LIMITS, WHY_WORDS, DIVE_LIMITS, styleFindings, diveIssues } = await bundled("voice");
const { SECTION_HEADING, ADDED_HEADING } = await bundled("types");
const { formatAskMessage, formatAskSettledMessage, formatDiscussMessage, formatDiveMessage, formatDiveReply, formatDroppedMessage, formatRoundMessage } = await bundled("machines");
const { QUESTION_MAX, OPTIONS_MAX, OPTION_MAX, WORDS_MAX } = await bundled("dives");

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

// ---- dives ----

/** Each key of the validator's DIVE_LIMITS: the part of a dive its row in voice.md names, and the unit the row counts in. */
const DIVE_LIMIT_ROWS = {
  topicWords: { part: "topic", unit: "words" },
  answerSentences: { part: "answer", unit: "sentences" },
  detailWords: { part: "detail", unit: "words" },
  snippets: { part: "snippets", unit: "snippets" },
};

expect(DIVE_LIMITS !== undefined && typeof diveIssues === "function", "src/core/voice.ts exports DIVE_LIMITS and diveIssues");
expect(typeof parseDive === "function", "src/core/workingCopy.ts exports parseDive");
expect(SECTION_HEADING !== undefined, "src/core/types.ts exports SECTION_HEADING");
if (DIVE_LIMITS !== undefined && existsSync(voiceFile)) {
  // voice.md's table has one row for each key of DIVE_LIMITS, in its order. The skill's step that writes dive.json gives
  // the same numbers, in the words `<n> <unit> or fewer`, so the two can't drift from the validator or from each other.
  const table = /^\| Part of a dive \| Limit \|\n\|[-|]+\|\n((?:\|.*\n)*)/m.exec(read(voiceFile));
  expect(table !== null, "voice.md has a table of a dive's limits headed | Part of a dive | Limit |");
  const rows = (table?.[1] ?? "").split("\n").filter(Boolean);
  const expected = Object.entries(DIVE_LIMITS).map(([key, limit]) => {
    const row = DIVE_LIMIT_ROWS[key];
    expect(row !== undefined, `scripts/lint-skill.mjs names the part and the unit of DIVE_LIMITS.${key} in DIVE_LIMIT_ROWS`);
    return row === undefined ? `| \`${key}\` | ${limit} |` : `| \`${row.part}\` | ${limit} ${row.unit} |`;
  });
  expect(JSON.stringify(rows) === JSON.stringify(expected), `voice.md's table of a dive's limits has the rows\n  ${expected.join("\n  ")}\ngot\n  ${rows.join("\n  ")}`);
  for (const [key, limit] of Object.entries(DIVE_LIMITS)) {
    const row = DIVE_LIMIT_ROWS[key];
    if (row === undefined) continue;
    const said = new RegExp(`\`${row.part}\`[^.]*\\b${limit} ${row.unit} or fewer|\\b${limit} \`${row.part}\` or fewer`);
    expect(said.test(skillMd), `SKILL.md gives a dive's ${row.part} ${limit} ${row.unit} or fewer`);
  }
  console.log(`a dive's limits: ${rows.map((row) => row.replace(/^\| `(.+)` \| (.+) \|$/, "$1 $2")).join(", ")}`);
}

if (SECTION_HEADING !== undefined) {
  // The heading comes first in a row, so the check of codes above never reads a section id as one.
  const table = /^\| Heading on the page \| Section id \| Holds \|\n\|[-|]+\|\n((?:\|.*\n)*)/m.exec(loop);
  expect(table !== null, "review-loop.md has a table of sections headed | Heading on the page | Section id | Holds |");
  const rows = (table?.[1] ?? "").split("\n").filter(Boolean).map((row) => row.replace(/^(\| [^|]+ \| [^|]+ \|).*$/, "$1"));
  // The last row is every section the agent added with words of its own, called by its title.
  const expected = [...Object.entries(SECTION_HEADING).map(([id, heading]) => `| ${heading} | \`${id}\` |`), "| The section's `title` | `page:<key>` |"];
  expect(JSON.stringify(rows) === JSON.stringify(expected), `review-loop.md's table of sections has the rows\n  ${expected.join("\n  ")}\ngot\n  ${rows.join("\n  ")}`);
  expect(loop.includes(`"${ADDED_HEADING}"`), `review-loop.md names a section the item no longer has "${ADDED_HEADING}"`);
}

/** A number as the skill writes one, with a comma at the thousands. */
const written = (n) => n.toLocaleString("en-GB");
/** Whether `text` holds `phrase`. A phrase that opens with a number is not found inside a longer number. */
const states = (text, phrase) => new RegExp(`(?<![\\d,])${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(text);

const askLimits = [QUESTION_MAX, OPTIONS_MAX, OPTION_MAX];
expect(askLimits.every(Number.isInteger), "src/core/dives.ts exports QUESTION_MAX, OPTIONS_MAX and OPTION_MAX");
if (askLimits.every(Number.isInteger)) {
  // One sentence of review-loop.md gives all three, so the sentence is checked whole.
  const said = `\`review ask\` takes one question of ${written(QUESTION_MAX)} characters at the most, and up to ${written(OPTIONS_MAX)} \`--option\` values of ${written(OPTION_MAX)} characters at the most`;
  expect(loop.includes(said), `review-loop.md says: ${said}`);
  console.log(`review ask: a question of ${QUESTION_MAX} characters, ${OPTIONS_MAX} options of ${OPTION_MAX}`);
}

expect(Number.isInteger(WORDS_MAX), "src/core/dives.ts exports WORDS_MAX");
if (Number.isInteger(WORDS_MAX)) {
  const said = `\`review reply\` takes a reply of ${written(WORDS_MAX)} characters at the most`;
  expect(loop.includes(said), `review-loop.md says: ${said}`);
  console.log(`review reply: a reply of ${WORDS_MAX} characters`);
}

/** Each key of the validator's DIVE_MAX: the field whose line in review-loop.md gives the cap, and the words the line gives it in. */
const DIVE_CAP_ROWS = {
  topic: { field: "topic", said: (cap) => `${cap} characters at the most` },
  answer: { field: "answer", said: (cap) => `${cap} characters at the most` },
  detail: { field: "detail", said: (cap) => `${cap} characters at the most` },
  code: { field: "snippets", said: (cap) => `\`code\` of ${cap} characters at the most` },
  snippets: { field: "snippets", said: (cap) => `holds ${cap} at the most` },
};

expect(DIVE_MAX !== undefined, "src/core/workingCopy.ts exports DIVE_MAX");
if (DIVE_MAX !== undefined) {
  // review-loop.md lists dive.json's fields one to a line, and a field's line gives its caps. A key with no entry in
  // DIVE_CAP_ROWS fails, so a new cap can't go untaught.
  for (const [key, cap] of Object.entries(DIVE_MAX)) {
    const row = DIVE_CAP_ROWS[key];
    expect(row !== undefined, `scripts/lint-skill.mjs names the field and the words of DIVE_MAX.${key} in DIVE_CAP_ROWS`);
    if (row === undefined) continue;
    const line = new RegExp(`^- \`${row.field}\` .*$`, "m").exec(loop)?.[0] ?? "";
    expect(states(line, row.said(written(cap))), `review-loop.md's line for dive.json's \`${row.field}\` says: ${row.said(written(cap))}`);
  }
  console.log(`dive.json's caps: ${Object.entries(DIVE_MAX).map(([key, cap]) => `${key} ${written(cap)}`).join(", ")}`);
}

const turnFormatters = [formatRoundMessage, formatDiveMessage, formatDiveReply, formatDroppedMessage, formatAskMessage, formatAskSettledMessage, formatDiscussMessage];
expect(turnFormatters.every((format) => typeof format === "function"), "src/core/machines.ts exports formatRoundMessage, formatDiveMessage, formatDiveReply, formatDroppedMessage, formatAskMessage, formatAskSettledMessage and formatDiscussMessage");
if (turnFormatters.every((format) => typeof format === "function")) {
  // The app's own formatters build each message, from the placeholders the skill writes for a review's id, a round's or
  // a dive's number, an item's id and a question's number. So a first line the app starts to send can't go untaught, and
  // review-loop.md's tables can't keep one that is gone. The rounds' first lines, of each kind, have a table of their own, then the dives', the Asks' and the disposable thread's.
  const to = { review: "<id>", dive: "<n>" };
  const first = { ...to, item: "<item>", sectionHeading: "What it does", quote: "words", diff: null, parentTopic: null, previous: null, cli: null, home: null };
  const ordinal = { review: to.review, round: "<n>", cli: null, home: null };
  const roundMessages = [
    formatRoundMessage({ ...ordinal, kind: "changes", chains: 2 }),
    formatRoundMessage({ ...ordinal, kind: "sync", behind: 1, uncovered: 1 }),
    formatRoundMessage({ ...ordinal, kind: "tighten", items: 1, hasPath: false }),
  ];
  const diveMessages = [
    formatDiveMessage(first),
    formatDiveMessage({ ...first, parentTopic: "a topic" }),
    formatDiveMessage({ ...first, previous: { n: "<n>", topic: "a topic" } }),
    formatDiveMessage({ ...first, sectionHeading: "The files", diff: { file: "src/app.ts", lines: { side: "after", from: 1, to: 2 } } }),
    formatDiveReply({ ...to, turn: { kind: "words", text: "words", question: "<q>" } }),
    formatDiveReply({ ...to, turn: { kind: "words", text: "words", question: null } }),
    formatDiveReply({ ...to, turn: { kind: "retry" } }),
    formatDroppedMessage(to.review, to.dive),
  ];
  const asked = { review: to.review, chain: "<n>", question: "words", sections: null, cli: null, home: null };
  const askMessages = [
    formatAskMessage({ ...asked, about: { kind: "section", item: "<item>", section: "summary", quote: "words" } }),
    formatAskMessage({ ...asked, about: { kind: "diff", item: "<item>", diff: { file: "src/app.ts", lines: null }, quote: "words" } }),
    formatAskMessage({ ...asked, about: { kind: "item", item: "<item>" } }),
    formatAskMessage({ ...asked, about: { kind: "review" } }),
    formatAskSettledMessage(to.review, "<n>"),
  ];
  const discussed = { review: to.review, chain: "<n>", itemTitle: "A title", sections: [], entries: [], readIn: "Read in the checkout.", cli: null, home: null };
  const discussMessages = [
    formatDiscussMessage({ ...discussed, about: { kind: "section", item: "<item>", section: "summary", quote: "words" } }),
    formatDiscussMessage({ ...discussed, about: { kind: "item", item: "<item>" } }),
    formatDiscussMessage({ ...discussed, about: { kind: "review" }, itemTitle: null, sections: null }),
  ];
  const messages = [...roundMessages, ...diveMessages, ...askMessages, ...discussMessages];
  const head = `[review] review ${to.review} `;
  const firstLines = (messages) => messages.map((message) => message.split("\n")[0]);
  expect(firstLines(messages).every((line) => line.startsWith(head)), `every message of a round, or to a dive's, an Ask's or a disposable thread, starts ${head}`);
  const endingsOf = (messages) => [...new Set(firstLines(messages).map((line) => line.slice(head.length)))];
  const endings = endingsOf(messages);

  // The ending comes first in a row, in backticks. The check of codes above reads only a cell of lower-case letters,
  // so it takes none of these for a code.
  const tables = [...loop.matchAll(/^\| The first line ends \| The turn is \|\n\|[-|]+\|\n((?:\|.*\n)*)/gm)];
  expect(tables.length === 4, `review-loop.md has four tables headed | The first line ends | The turn is |, the rounds', the dives', the Asks' and then the disposable thread's, and it has ${tables.length}`);
  const tabled = [
    ["the rounds'", roundMessages],
    ["the dives'", diveMessages],
    ["the Asks'", askMessages],
    ["the disposable thread's", discussMessages],
  ];
  for (const [i, [whose, messages]] of tabled.entries()) {
    const rows = (tables[i]?.[1] ?? "").split("\n").filter(Boolean).map((row) => row.replace(/^(\| [^|]+ \|).*$/, "$1"));
    const expected = endingsOf(messages).map((ending) => `| \`${ending}\` |`);
    expect(JSON.stringify(rows) === JSON.stringify(expected), `review-loop.md's table of ${whose} first lines has the rows\n  ${expected.join("\n  ")}\ngot\n  ${rows.join("\n  ")}`);
  }

  // SKILL.md's list of branches names a first line by how it ends, and may leave the dive's number off.
  const branches = /^Pick the branch that matches the turn:\n\n((?:- .*\n)+)/m.exec(skillMd)?.[1] ?? "";
  expect(branches !== "", "SKILL.md lists its branches under the line: Pick the branch that matches the turn:");
  // Only a bullet that sends a turn somewhere counts. The last bullet names `· words` too, for a turn with no first line.
  const routing = branches.split("\n").filter((bullet) => bullet.startsWith("- For "));
  const named = routing.flatMap((bullet) => [...bullet.matchAll(/`(· [^`]+)`/g)].map((m) => m[1]));
  for (const ending of endings) expect(named.some((end) => ending.endsWith(end)), `SKILL.md's list of branches has one for a first line that ends \`${ending}\``);
  // A bullet that sends a turn to a section is only as good as the section, so each section it names must be there.
  for (const [, section] of branches.matchAll(/follow \*\*([^*]+)\*\*/g)) expect(skillMd.includes(`\n## ${section}\n`), `SKILL.md has the section ## ${section}, which its list of branches sends a turn to`);
  // The user's later turns in a disposable thread come with no first line, so only their own bullet sends them on.
  const later = branches.split("\n").filter((bullet) => /^- A turn in a disposable thread with no `\[review\]` line .*\*\*Discuss a chain\*\*/.test(bullet));
  expect(later.length === 1, "SKILL.md's list of branches sends a turn in a disposable thread with no `[review]` line to **Discuss a chain**");
  console.log(`first lines: ${endings.join(", ")}`);
}

// The worked dive sits outside references/example/, which is read whole as a working copy.
const diveFile = join(skill, "references", "example-dive.json");
expect(existsSync(diveFile), "references/example-dive.json is there");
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
