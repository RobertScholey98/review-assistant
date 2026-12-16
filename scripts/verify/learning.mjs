// From the built app root: node scripts/verify/learning.mjs [output-directory]
import { capturePrivate } from "../lib/privateCapture.mjs";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { chromium } from "playwright";
import { removeQuietly, selectInSummary, tempDir } from "../lib/harness.mjs";
import { code, file, item, prepare, selection, start } from "./learning-fixture/review.mjs";

const output = process.argv[2];
if (output) mkdirSync(output, { recursive: true });
const temp = tempDir("learning-");
const home = join(temp, "profile");
process.env.REVIEW_HOME = home;
process.env.REVIEW_RUNTIME = "private";
// Never let an enclosing Git command or the user's hooks redirect the fixture's commits.
for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];
process.env.GIT_CONFIG_GLOBAL = join(temp, "gitconfig");
process.env.GIT_CONFIG_NOSYSTEM = "1";

const reminder = "Check with the fleet owner before signing off.";
const note = "Remember to ask the dispatch team about rural routes.";
const suggested = "How does the upper bound work?";
const free = "What happens at exactly five minutes?";
const revisionNote = "Show the boundary with two examples.";
const passage = "The maximum interval is measured in seconds. Longer intervals are rejected.";
const revised = "At 300 seconds the check passes. At 301 seconds it fails.";
const privateLearning = [suggested, free, revisionNote, passage, revised, "How polling is limited"];
const checks = [], files = [], errors = [], observations = [];
const report = {
  checks, files, errors,
  simulatedProvider: {
    description: "In-process FakeBridge. Scripted read-only responses. Writer messages are recorded only. No providers or runtime processes launched.",
    observations,
  },
};
let browser, page, server, review;
let step = "Start the offline fixture";
const at = (name) => { step = name; console.log("\n" + step); };
function check(name, observed, expected) {
  const result = { name, observed, expected, passed: false };
  checks.push(result);
  assert.deepEqual(observed, expected, name);
  result.passed = true;
  console.log("OK", name);
}

// A failed navigation or a server error can include the launch URL or local filesystem paths.
const sensitive = /[\w.+-]+@[\w.-]+|[\w-]{43,}|(?:\/(?:Users|home|private|var|tmp)\/|[A-Z]:[\\/])[^\n"']+/i;
const clean = (text) => stripVTControlCharacters(text).replace(new RegExp(sensitive.source, "gi"), "[redacted]");
const find = (s) => page.locator(s);
const click = (s) => find(s).click();
const wait = (s) => find(s).waitFor();
const hidden = (s) => find(s).waitFor({ state: "hidden" });
async function shot(name, label) {
  if (!output || !page) return;
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  const file = "learning-" + name + ".png";
  const masked = await capturePrivate(page, { path: join(output, file) });
  files.push({ file, masked, label, ...page.viewportSize(), theme: "light", reduced: true });
}

async function openItem() {
  const card = find(`[data-review-card="${review.id}"] [data-card-open]`);
  await card.or(find("[data-review-panel-head]")).first().waitFor();
  if (await card.isVisible()) await card.click();
  const chapter = find("[data-chapter-label]");
  await chapter.waitFor();
  if (await chapter.getAttribute("aria-expanded") !== "true") await chapter.click();
  await click(`[data-item-row="${item}"]`);
  await wait("[data-item-summary]");
}

async function noDelivery(label) {
  await server.service.idle();
  check(label, [server.bridge.started.length, server.bridge.sent.length], [observations.length, 0]);
}

// Inspect actual outbound prompts in memory. Do not write full prompts, paths or credentials to the report.
async function delivery(purpose, required, answer) {
  await server.service.idle();
  const { started, sent } = server.bridge;
  check(purpose + " starts one new session", [started.length, sent.length], [observations.length + 1, 0]);
  const run = started.at(-1);
  const writer = answer === undefined;
  const has = (value) => run.message.includes(value);
  const observed = {
    purpose, access: run.agent?.access, worktreeRequested: run.worktree !== null,
    requiredTextPresent: required.every(has), containsPrivateNote: has("rural routes") || has(reminder),
    containsLearnMaterial: privateLearning.some(has), simulatedAnswer: !writer,
  };
  observations.push(observed);
  check(purpose + " access and context", [observed.access, observed.worktreeRequested, observed.requiredTextPresent, observed.containsPrivateNote],
    [writer ? "ask" : "read-only", false, true, false]);
  if (!writer) {
    check(purpose + " uses the reviewed commits without local paths", [has(review.base), has(review.tip), sensitive.test(run.message)], [true, true, false]);
    await server.respond(run.thread, answer);
  }
  return run;
}

async function mutate(path, action) {
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith(path), { timeout: 12000 }),
    action(),
  ]);
  const result = await response.json();
  if (!result.ok) throw Error(path + " " + result.error.code + " " + result.error.message);
  return result.data;
}

async function noteAndPark() {
  at("Park the item and save a private note from selected text");
  await click('[data-verdict-bar] [aria-label="Park for later"]');
  await wait('[data-verdict-bar] [aria-label="Unpark"][aria-pressed=true]');
  await click("[data-reminder-open]");
  await click("[data-reminder-reason]");
  await click('[data-reason="ask"]');
  await find("[data-reminder-form] textarea").fill(reminder);
  await shot("reminder", "Optional context for a parked question before contacting someone");
  await click("[data-reminder-save]");
  await hidden("[data-reminder-form]");
  await find("[data-parked-reminder]").getByText(reminder, { exact: false }).waitFor();
  await selectInSummary(page, selection);
  await click("[data-pill-note]");
  await find("[data-private-note] textarea").fill(note);
  await shot("note", "Private reminder attached to the selected words on a parked item");
  await click("[data-save-note]");
  await hidden("[data-private-note]");
  await noDelivery("Saving a note and parking start no session");
}

async function learn() {
  at("Learn from a selection and ask a suggested question");
  await selectInSummary(page, selection);
  await shot("selection", "Comment, Learn and Note on selected review text");
  const { learn: n } = await mutate("/learn", () => click("[data-pill-dive]"));
  const endpoint = "/learn/" + n;
  const questions = [suggested, "Where is the new limit defined?"];
  await delivery("Suggestions", [selection], { questions });
  await wait('[data-learn-suggestion="1"]');
  check("Suggested questions appear in order", await find("[data-learn-suggestion]").allTextContents(), questions);
  await click('[data-learn-suggestion="0"]');
  check("The suggestion is editable before submission", await find("[data-learn-words]").inputValue(), suggested);
  await shot("suggestions", "A suggested question staged for the selected passage");
  const ask = () => mutate(endpoint, () => click("[data-learn-ask]"));
  await ask();
  const citation = { file, code, caption: "The new upper bound in seconds" };
  await delivery("Initial explanation", [selection, suggested], {
    title: "How polling is limited",
    passages: [{ heading: "The upper bound", text: passage, citations: [citation] }],
  });
  const doc = async () => (await review.view()).learning.find((d) => d.n === n);
  const first = await doc();
  check("Learn records the exact selection and comparison", [first.source.about.quote, first.source.origin.exact, first.source.origin.base, first.source.origin.tip],
    [selection, true, review.base, review.tip]);
  const p = first.current.document.passages[0].id;
  check("The citation matches line one of the reviewed file", first.current.document.passages[0].citations,
    [{ ...citation, lines: { from: 1, to: 1 }, revision: review.tip }]);
  await find("[data-learn-citation]").getByText(code, { exact: true }).waitFor();
  await shot("explanation", "First explanation with a verified code citation");

  at("Quote part of a passage and ask a free question");
  const quote = "Longer intervals are rejected.";
  await find("[data-quote-body] p").evaluate((node, quote) => {
    const text = node.firstChild;
    const i = text.data.indexOf(quote);
    getSelection().setBaseAndExtent(text, i, text, i + quote.length);
  }, quote);
  await click("[data-quote-selection]");
  await find("[data-learn-quote] textarea").fill(revisionNote);
  await find("[data-learn-words]").fill(free);
  await shot("follow-up", "A free question with a comment on the quoted passage");
  await ask();
  await delivery("Cited revision", [free, revisionNote, quote, p, code], {
    edits: [{ op: "replace", passage: p, with: { text: revised, citations: [citation] } }],
  });
  await find('[data-passage][data-change="Updated"]').getByText(revised, { exact: true }).waitFor();
  const second = await doc();
  check("Revision is linked to the quoted passage", [second.current.parent, second.current.replaced, second.questions[1].quotes],
    [first.current.n, [p], [{ passage: p, quote, comment: revisionNote }]]);
  await shot("revision", "The updated passage and its retained code citation");
  await mutate(endpoint, () => click("[data-learn-undo]"));
  await find("[data-passage]").getByText(passage, { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await hidden("[data-learn-dialog]");
  at("Reload and reopen the saved explanation from the library");
  await page.reload();
  // Electron restores the erased UI hash after reload. Reproduce that navigation in Chromium.
  await page.goto(server.url);
  await openItem();
  await wait('[data-verdict-bar] [aria-label="Unpark"][aria-pressed=true]');
  await click("[data-status-open]");
  const parked = find("[data-review-status] button").filter({ hasText: note });
  await parked.waitFor();
  check("Review status keeps the item parked with its personal note", await parked.getByText(/Parked\s*Private note/).isVisible(), true);
  check("A private question stays attached after reopening the review", await parked.locator("[data-status-reminder]").innerText(), "Ask someone · " + reminder);
  await shot("parked", "The parked item, selected passage and saved reminder after reload");
  await parked.click();
  await hidden("[data-review-status]");
  await click("[data-learn-library]");
  await find("[data-learn-search]").fill(free);
  await click(`[data-learn-open="${n}"]`);
  await find("[data-passage]").getByText(passage, { exact: true }).waitFor();
  const reopened = await doc();
  check("Undo survives reload with both revisions", [reopened.current.n, reopened.revisions.map((r) => r.n)], [first.current.n, [first.current.n, second.current.n]]);
  await click("[data-learn-history]");
  await wait(`[data-learn-restore="${second.current.n}"]`);
  await shot("history", "Reopened revision history after undo and reload");
  await page.keyboard.press("Escape");
  await hidden("[data-learn-dialog]");
  check("Learning created no review messages or pending requests", [(await review.details()).chains.length, (await review.view()).rounds.open.length], [0, 0]);
}

const foot = "[data-comments-new]";
const card = (n) => `[data-chain-card="${n}"]`;
const row = (n) => `[data-comment-row="${n}"]`;
const pending = async () => (await review.view()).rounds.open.map((request) => request.chain);
const details = async (n) => (await review.details()).chains.find((chain) => chain.n === n);
const change = "Please reduce the maximum interval to 240 seconds.";
const later = "Add a test for intervals above four minutes.";

async function comment(scope, text, route, { readOnly = false, screenshot } = {}) {
  await find(scope + " [data-chain-words]").fill(text);
  if (readOnly) await click(scope + ' [data-comment-access="read-only"]');
  const controls = find(scope + " [data-private-comment]");
  await controls.evaluate((el) => el.scrollIntoView({ block: "center" }));
  check("Composer intent for “" + text + "”", [await controls.getAttribute("data-private-comment"), await controls.getAttribute("data-route")],
    [readOnly ? "read-only" : "auto", route]);
  if (screenshot) await shot(...screenshot);
  const button = route === "change" ? "[data-add-pending]" : "[data-send-now]";
  const result = await mutate("/conversation", () => click(scope + " " + button));
  check("Server route for “" + text + "”", result.route.kind, route);
  return result.chain;
}

async function citedQuestion(diff) {
  const label = diff ? "Code question" : "Text question";
  at(label + " from an exact selection");
  const quote = diff ? code : selection;
  const question = diff ? "Does this include exactly 300 seconds?" : "How much shorter is the longest interval?";
  const answer = diff ? "Yes. The check on line 4 accepts 300 seconds." : "The maximum drops from fifteen minutes to five, a reduction of ten minutes.";
  if (diff) {
    await click(`[data-diff-open="${file}"]`);
    await find('[data-viewer="diff"] [data-diff-line][data-new="1"]').evaluate((line) => {
      line.scrollIntoView({ block: "center" });
      getSelection().selectAllChildren(line);
    });
  } else await selectInSummary(page, quote);
  await click("[data-pill-comment]");
  check(label + " quotes the selection", await find("[data-chain-box] [data-chain-quote]").innerText(), quote);
  const n = await comment("[data-chain-box]", question, "investigate", {
    screenshot: diff ? ["code-question", "Read-only question on the added line in the diff"] : undefined,
  });
  await hidden("[data-chain-box]");
  await delivery(label, [question, "> " + quote, file], answer);
  if (diff) await click("[data-viewer-close]");
  const chain = await details(n);
  const { origin, anchor, entries } = chain;
  check(label + " keeps its original source", [origin.exact, origin.excerpt, origin.base, origin.tip, anchor.item, anchor.kind, anchor.diff ?? anchor.section],
    [true, quote, review.base, review.tip, item, diff ? "diff" : "section", diff ? { file, lines: { side: "after", from: 1, to: 1 } } : "summary"]);
  check(label + " answers exactly the selected question", [entries.map((e) => e.kind), chain.ask.answers[entries[1].seq]], [["ask", "reply"], [entries[0].seq]]);
  const inline = find(card(n));
  const marker = find(`[data-chain-marker="${n}"]`);
  await inline.or(marker).first().waitFor();
  if (!await inline.isVisible()) await marker.click();
  await inline.getByText(answer, { exact: true }).waitFor();
  check(label + " inline conversation", await inline.locator("[data-chain-text]").allInnerTexts(), [question, answer]);
  check(label + " inline origin and question link", [
    await inline.locator("[data-chain-quote]").innerText(), await inline.locator("[data-origin]").getAttribute("data-origin"),
    await inline.locator("[data-answer-to]").getAttribute("data-answer-to"),
  ], [quote, review.tip, String(entries[0].seq)]);
  await dismissNotice();
  await inline.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await shot(diff ? "code-answer" : "text-answer", label + " with the private answer at its source");
  if (diff) {
    const follow = await comment(card(n), change, "change", {
      screenshot: ["change", "An explicit edit follows the answer in the same conversation"],
    });
    check("The change stays in the code conversation", [follow, (await details(n)).entries.map((e) => e.kind)], [n, ["ask", "reply", "request"]]);
    await inline.locator("[data-message-outcome]").filter({ hasText: "Pending review" }).waitFor();
    await noDelivery("Adding to pending sends nothing");
  }
  const outcome = await inline.locator("[data-message-outcome]").evaluate((el) => el.firstChild.textContent.trim());
  check(label + " inline outcome", outcome, diff ? "Pending review" : "Answered privately");
  if (await inline.locator("[data-chain-close]").isVisible()) await inline.locator("[data-chain-close]").click();
  return { n, quote, question, answer, outcome, first: entries[0].seq };
}

async function messages(text, diff) {
  at("Compare Messages with the two inline conversations");
  await click("[data-comments-entry]");
  await click('[data-filter-chip="all"]');
  for (const { n, quote, question, answer, outcome, first } of [text, diff]) {
    const message = find(row(n));
    await message.locator("[data-message-log] summary").click();
    await message.locator("[data-answer-to]").waitFor();
    check("Messages matches the source and outcome for “" + quote + "”", [
      await message.locator("[data-comment-quote]").innerText(), await message.locator("[data-origin]").getAttribute("data-origin"),
      await message.locator("[data-message-outcome]").innerText(), await message.locator("[data-answer-to]").getAttribute("data-answer-to"),
    ], [quote, review.tip, outcome, String(first)]);
    check("Messages matches the inline transcript for “" + quote + "”", await message.locator("[data-message-entry] p").allInnerTexts(),
      n === diff.n ? [question, answer, change] : [question, answer]);
  }
  await dismissNotice();
  await shot("messages", "Two conversations with matching citations, answers and a pending follow-up");
  await click(row(diff.n) + " [data-comment-open]");
  await find(card(diff.n)).getByText(change, { exact: true }).waitFor();
  if (await find(card(diff.n) + " [data-chain-close]").isVisible()) await click(card(diff.n) + " [data-chain-close]");
}

async function dismissNotice() {
  // Answer notifications can cover the composer in the right margin.
  const close = find("[data-toast-close]").last();
  if (await close.isVisible()) await close.click();
}

async function boundaries(diff) {
  at("Clarify mixed intent and override a direct request with Read-only");
  const mixed = "Change the interval to 60 seconds. What happens to battery life?";
  const clarify = "Do you want to change the limit or just investigate the impact on battery life?";
  const forced = "Remove the upper limit entirely.";
  const answer = "That would let every positive interval through. I have made no changes.";
  check("Only the code change is pending", await pending(), [diff.n]);
  for (const [text, response, readOnly] of [[mixed, clarify, false], [forced, answer, true]]) {
    const n = await comment(foot, text, readOnly ? "investigate" : "clarify", {
      readOnly,
      screenshot: readOnly ? ["read-only", "Read-only overrides an explicit edit request"] : ["clarify", "A mixed request asks for clarification before a change"],
    });
    const run = await delivery(readOnly ? "Forced read-only" : "Clarification", [text], response);
    check("Clarification prompt for “" + text + "”", run.message.includes("it isn't clear which"), !readOnly);
    await find(`[data-entry-chain="${n}"]`).getByText(response, { exact: true }).waitFor();
    await dismissNotice();
    check("No change queued by “" + text + "”", [(await details(n)).entries.map((e) => e.kind), await pending()], [["ask", "reply"], [diff.n]]);
  }
  await shot("clarification", "Two private answers with only the earlier change pending");
}

async function promotion() {
  at("Preview and explicitly promote only the edited text of a saved note");
  await click("[data-item-note]");
  const field = find("[data-private-note] textarea");
  const original = await field.inputValue();
  const source = await find("[data-note-source]").innerText();
  check("The saved words survive reload separately from their source", original, note);
  check("The personal note points at the exact selection and revision", [selection, review.tip.slice(0, 8)].every(s => source.includes(s)), true);
  await click("[data-promote-note]");
  check("The preview starts with the saved note", await find("[data-feedback-text]").inputValue(), original);
  check("Feedback previews the selection and revision separately", await find("[data-feedback-source]").innerText(), source);
  const promoted = "Which intervals are still valid on slow connections?";
  await find("[data-feedback-text]").fill(promoted);
  await noDelivery("Previewing and editing promotion sends nothing");
  await shot("promotion", "Edited feedback before the reviewer chooses Ask read-only");
  const result = await mutate("/conversation", () => click("[data-promote-confirm]"));
  check("Explicit promotion asks a question", result.route.kind, "investigate");
  await hidden("[data-feedback-preview]");
  check("Promoting keeps the original note intact", await field.inputValue(), original);
  await page.keyboard.press("Escape");
  await hidden("[data-private-note]");
  await delivery("Edited promotion", [promoted], "The same bounds apply regardless of connection speed.");
  const sent = await details(result.chain);
  check("Only the edited words became a comment", sent.entries[0].text, promoted);
  check("Feedback opens on the saved selection and comparison", [sent.anchor.quote, sent.origin.tip], [selection, review.tip]);
  const inline = find(card(result.chain));
  const marker = find(`[data-chain-marker="${result.chain}"]`);
  await inline.or(marker).first().waitFor();
  if (!await inline.isVisible()) await marker.click();
  await inline.locator('[data-chain-entry="reply"]').first().waitFor();
  await dismissNotice();
  await click("[data-item-note]");
  check("Reopening the note still shows the private words", await field.inputValue(), original);
  await page.keyboard.press("Escape");
  await hidden("[data-private-note]");
  return promoted;
}

async function rounds(text, diff, promoted) {
  at("Guard the pending batch and send only the original request");
  const reply = card(diff.n);
  const words = find(reply + " [data-chain-words]");
  await words.fill(later);
  await wait(reply + " [data-add-pending]");
  await words.evaluate((el) => el.scrollIntoView({ block: "center" }));
  check("Send now cannot sweep in the existing batch", await find(reply + " [data-send-now]").isDisabled(), true);
  await click("[data-rounds-menu]");
  await wait("[data-rounds-popup]");
  check("Only the pending request appears in the send menu", await find("[data-round-words]").allInnerTexts(), [change]);
  await shot("pending", "The send menu excludes a second request still in the composer");
  await page.keyboard.press("Escape");
  await hidden("[data-rounds-popup]");
  await noDelivery("The new draft and pending batch have not been dispatched");
  await mutate("/actions", () => click("[data-send-changes]"));
  const writer = await delivery("Sent round", [change, file]);
  const firstRound = (await details(diff.n)).entries.at(-1).round;
  check("Sending takes only the single pending change", [firstRound, await pending()], [1, []]);
  check("The writer prompt omits private conversations and the later draft",
    [text.question, text.answer, diff.question, diff.answer, promoted, later].some((s) => writer.message.includes(s)), false);
  at("Add a later request on the same chain while the simulated writer is still active");
  // A conversation folds to a margin marker while its writer is working.
  await click(`[data-chain-marker="${diff.n}"][data-chain-state="working"]`);
  check("Sending the round keeps the unsent follow-up draft", await words.inputValue(), later);
  const n = await comment(reply, later, "change");
  await noDelivery("The later request stays local until explicitly sent");
  const requests = (await details(n)).entries.filter((e) => e.kind === "request");
  check("Same conversation keeps two distinct requests",
    [n, await pending(), requests.map((e) => [e.text, e.round])], [diff.n, [diff.n], [[change, firstRound], [later, null]]]);
  const agentView = await review.context(writer.thread);
  const context = JSON.stringify(agentView);
  report.simulatedProvider.writerContext = {
    containsQuestionOnRequestedChain: context.includes(diff.question),
    containsAnswerOnRequestedChain: context.includes(diff.answer),
    containsLaterRequest: context.includes(later),
  };
  check("The writer can read the selected conversation up to the sent request",
    agentView.rounds?.chains.map((chain) => [chain.n, chain.entries.map((e) => e.text)]),
    [[diff.n, [diff.question, diff.answer, change]]]);
  check("The writer cannot read later requests or unrelated private content",
    [later, note, reminder, ...privateLearning, text.question, text.answer, promoted].some((s) => context.includes(s)), false);
  await dismissNotice();
  await click("[data-rounds-menu]");
  await wait('[data-underway-round="1"]');
  check("The menu separates underway and pending changes", [
    await find("[data-underway-round] [data-round-words]").allInnerTexts(),
    await find("[data-round-group] [data-round-words]").allInnerTexts(),
  ], [[change], [later]]);
  await shot("rounds", "Round one in progress and the next request still pending");
  check("No note in outbound messages or Learn material outside Learn",
    observations.filter((r) => r.containsPrivateNote || (r.containsLearnMaterial && !["Initial explanation", "Cited revision"].includes(r.purpose))), []);
  check("No provider changed the checkout", review.checkout(), [review.tip, ""]);
}

try {
  server = await start(home);
  review = await prepare(server, home, temp);
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 920 }, colorScheme: "light", reducedMotion: "reduce" });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(clean(e.message)));
  await page.goto(server.url);
  await openItem();
  await noteAndPark();
  await learn();
  const text = await citedQuestion(false);
  const diff = await citedQuestion(true);
  await messages(text, diff);
  await boundaries(diff);
  const promoted = await promotion();
  await rounds(text, diff, promoted);
  check("Renderer exceptions", errors, []);
  console.log(`Passed ${checks.length} assertions with ${observations.length} simulated sessions.`);
} catch (error) {
  report.failure = { step, message: clean(error.message) };
  await shot("failure", step).catch(() => {});
  console.error(step, report.failure.message);
  process.exitCode = 1;
} finally {
  try {
    const redact = (_, value) => typeof value === "string" ? clean(value) : value;
    if (output) writeFileSync(join(output, "learning.json"), JSON.stringify(report, redact, 2) + "\n");
  } finally {
    await Promise.all([browser?.close(), server?.close()]).finally(() => removeQuietly(temp));
  }
}
