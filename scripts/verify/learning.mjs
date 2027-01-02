import { scriptPlanner } from "../lib/scriptPlanner.mjs";
// From the built app root: node scripts/verify/learning.mjs [output-directory]
import { capturePrivate } from "../lib/privateCapture.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { chromium } from "playwright";
import { commit, removeQuietly, selectInSummary, tempDir, uiClient, write } from "../lib/harness.mjs";
import { attach, code, file, item, prepare, selection, start } from "./learning-fixture/review.mjs";

const output = process.argv[2];
if (output) mkdirSync(output, { recursive: true });
const temp = tempDir("learning-");
const home = join(temp, "profile");
const repo = join(temp, "fleet"); // Created by prepare() in the disposable fixture.
process.env.REVIEW_HOME = home;
process.env.REVIEW_RUNTIME = "private";
// Never let an enclosing Git command or the user's hooks redirect the fixture's commits.
for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];
process.env.GIT_CONFIG_GLOBAL = join(temp, "gitconfig");
process.env.GIT_CONFIG_NOSYSTEM = "1";

const reminder = "Check with the fleet owner before signing off.";
const note = "Remember to ask the dispatch team about rural routes.";
const codeNote = "Compare the rollout schedule with depot logs.";
const legacy = "Dispatcher handover notes.\n\nUnrelated maintenance memo.";
const privateNotes = [note, "rural routes", codeNote, "depot logs", ...legacy.split("\n\n"), reminder, "fleet owner"];
const citeNote = "Is this the only limit?";
const chatQuestion = "What happens at exactly five minutes?";
const chatAnswer = "The validator caps the gap between location reports at five minutes. Exactly 300 seconds still passes.";
const codeQuestion = "Could an overnight route need a different limit?";
const codeAnswer = "Every route shares the constant on `src/polling.ts:1`. A separate limit would need a second constant.";
const suggestion = "Name the overnight limit as its own constant.";
// What the reader wrote and read in Chat. Only a later message in the same chat may carry it.
const privateChat = [citeNote, chatQuestion, chatAnswer, codeQuestion, codeAnswer, suggestion];
const chatPurposes = ["Chat question", "Chat follow-up"];
const privateConversations = [];
const checks = [], files = [], errors = [], observations = [], followUps = [];
const report = {
  checks, files, errors,
  simulatedProvider: {
    description: "In-process FakeRuntime. Scripted read-only responses for Chat and private questions. A scripted writer reply follows a commit in the disposable fixture. No providers or runtime processes launched.",
    observations, followUps,
  },
};
let browser, page, server, review, ui;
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
const clean = (text) => stripVTControlCharacters(text)
  .replace(/(?:Bearer\s+|#ui=|(?:uiToken|agentToken)["':=\s]+)\S+|\b(?:sk-|gh[opusr]_|github_pat_)[a-z\d._-]{12,}/gi, "[redacted]")
  .replace(new RegExp(sensitive.source, "gi"), "[redacted]");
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

// Playwright's visible state alone also matches content outside a scrollport.
async function focusedShot(name, label, ...targets) {
  const inView = await Promise.all(targets.map(target => target.evaluate(el => new Promise(resolve => {
    const observer = new IntersectionObserver(([entry]) => {
      observer.disconnect();
      const { x, y, width, height } = el.getBoundingClientRect();
      resolve(entry.intersectionRatio > 0.98 && width > 8 && height > 8 &&
        el.contains(document.elementFromPoint(x + width / 2, y + height / 2)));
    });
    observer.observe(el);
  }))));
  check("Visible evidence for “" + label + "”", inView, targets.map(() => true));
  await shot(name, label);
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
  check(label, [server.bridge.started.length, server.bridge.sent.length], [observations.length, followUps.length]);
}

// Inspect actual outbound prompts in memory. Do not write full prompts, paths or credentials to the report.
async function observeStart(purpose, required, writer) {
  await server.service.idle();
  const { started, sent } = server.bridge;
  if (purpose === "Assignment planning") check("Planning precedes dispatch", started[observations.length].title, "Plan change requests");
  else check(purpose + " starts one new session", [started.length, sent.length], [observations.length + 1, followUps.length]);
  const run = started[observations.length];
  const has = (value) => run.message.includes(value);
  const observed = {
    purpose, access: run.agent?.access, worktreeRequested: run.worktree !== null,
    requiredTextPresent: required.every(has), containsPrivateNote: privateNotes.some(has),
    containsChatMaterial: privateChat.some(has), simulatedAnswer: !writer,
    containsUnrelatedConversation: privateConversations.some(has),
  };
  observations.push(observed);
  check(purpose + " access and context", [observed.access, observed.worktreeRequested, observed.requiredTextPresent, observed.containsPrivateNote],
    [writer ? "ask" : "read-only", false, true, false]);
  return run;
}

async function delivery(purpose, required, answer, tip = review.tip) {
  const run = await observeStart(purpose, required, answer === undefined);
  if (answer !== undefined) {
    const has = (value) => run.message.includes(value);
    check(purpose + " uses the reviewed commits without local paths", [has(review.base), has(tip), sensitive.test(run.message)], [true, true, false]);
    await server.respond(run.thread, answer);
  }
  return run;
}

async function mutate(path, action, inspect) {
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith(path), { timeout: 12000 }),
    action(),
  ]);
  inspect?.(response.request().postDataJSON());
  const result = await response.json();
  if (!result.ok) throw Error(path + " " + result.error.code + " " + result.error.message);
  return result.data;
}

const workspace = () => "/v1/ui/reviews/" + review.id + "/workspace";
const saved = async (kind) => (await ui.call("GET", workspace())).find((m) => m.kind === kind && m.item === item);

async function selectCode() {
  await click(`[data-diff-open="${file}"]`);
  await find('[data-viewer="diff"] [data-diff-line][data-new="1"]').evaluate((line) => {
    line.scrollIntoView({ block: "center" });
    getSelection().selectAllChildren(line);
  });
}

async function legacyPreview() {
  at("Open a legacy note without inferring a source or sharing its contents");
  await click("[data-item-note]");
  const field = find("[data-private-note] textarea");
  check("Legacy note remains readable without a fabricated revision",
    [await field.inputValue(), (await find("[data-note-source]").innerText()).includes("Revision")], [legacy, false]);
  await click("[data-promote-note]");
  check("Both delivery paths are disabled for the blank legacy preview", [
    await find("[data-feedback-text]").inputValue(), await find("[data-promote-confirm]").isDisabled(),
    await find("[data-feedback-preview] [data-add-pending]").isDisabled(),
  ], ["", true, true]);
  await page.keyboard.press("Escape");
  await hidden("[data-feedback-preview]");
  check("Cancelling the preview preserves the legacy text", await field.inputValue(), legacy);
  await field.fill("");
  await field.press("ControlOrMeta+Enter");
  check("The keyboard shortcut cannot delete a note", (await saved("note")).value, legacy);
  await click("[data-save-note]");
  await hidden("[data-private-note]");
  await noDelivery("Previewing and removing a legacy note send nothing");
}

async function checkNotes(label) {
  const seen = { tip: review.tip, base: review.base };
  const diff = { file, lines: { side: "after", from: 1, to: 1 } };
  const mark = await saved("note");
  check(label, [mark.value, mark.notes], [note + "\n\n" + codeNote, [
    { text: note, seen, about: { kind: "section", item, section: "summary", quote: selection } },
    { text: codeNote, seen, about: { kind: "diff", item, diff, quote: code } },
  ]]);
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
  await wait("[data-pill-note]");
  await page.keyboard.press("Alt+n");
  await find("[data-private-note] textarea").fill(note);
  await click("[data-save-note]");
  await hidden("[data-private-note]");
  await selectCode();
  await click("[data-pill-note]");
  const field = find("[data-private-note] textarea");
  check("A different selection starts an empty note", await field.inputValue(), "");
  await field.fill(codeNote);
  await shot("note", "A second private note anchored to the added line and its comparison");
  await field.press("ControlOrMeta+Enter");
  await hidden("[data-private-note]");
  await click("[data-viewer-close]");
  await checkNotes("Keyboard save retains separate text and code anchors on the same item");
  await noDelivery("Saving notes and parking start no session");
}

const cited = [{ file, from: 1, to: 1, code }];
async function checkChat(label, scope) {
  check(label + " distinguishes the agent’s answer from the reader’s question", await scope.evaluate((el) => {
    const answer = el.querySelector('[data-chat-bubble="agent"]');
    const question = el.querySelector('[data-chat-bubble="user"]');
    const sender = answer.querySelector("[data-chat-sender]");
    const provider = answer.querySelector("[data-reply-provider]").dataset.replyProvider;
    const fill = getComputedStyle(answer).backgroundColor;
    return [
      sender.checkVisibility() && sender.innerText.trim() === (provider === "codex" ? "Codex" : "Claude"),
      fill !== "rgba(0, 0, 0, 0)" && fill !== getComputedStyle(question).backgroundColor,
      answer.getBoundingClientRect().left <= question.getBoundingClientRect().left,
    ];
  }), [true, true, true]);
}

async function verifiedSource(label, scope, { session, ...source }) {
  const reader = (await review.view()).sessions.find(s => s.key === session);
  // A fast answer can reach the item before the matching Activity update reaches the review.
  assert.equal(typeof session, "string");
  assert.match(session, /^[a-z0-9_-]+$/i);
  const target = scope.locator(`[data-reply-session="${session}"]`);
  const start = Date.now();
  const painted = await target.isVisible();
  await target.waitFor({ state: "visible", timeout: 4_000 });
  if (!painted) console.log("  Activity details arrived after the answer (" + (Date.now() - start) + " ms)");
  check(label + " links to the recorded read-only session", [
    reader?.role, reader?.agent?.access, await target.getAttribute("data-reply-provider"),
  ], ["question", "read-only", reader?.agent?.provider]);
  return source;
}
async function questionEvidence(label, scope, source, latest, citations) {
  return answerEvidence(label, scope, await verifiedSource(label, scope, source), latest, citations);
}
async function answerEvidence(label, scope, source, latest = review.tip, citations) {
  const evidence = scope.locator("[data-answer-on]");
  await evidence.waitFor();
  const revision = evidence.locator("[data-answer-revision]");
  const collapsed = await revision.evaluate(el => !el.open);
  if (collapsed) await revision.locator("summary").click();
  const text = await evidence.innerText();
  if (collapsed) await revision.locator("summary").click();
  check(label + " identifies the delivered comparison and context", [
    source, await evidence.getAttribute("data-answer-on"), text.includes("Answered on " + review.tip.slice(0, 8)),
    text.includes("Base " + review.base.slice(0, 8)), await evidence.locator("[data-answer-partial]").count(),
    text.includes(latest === review.tip ? "Latest revision" : "Earlier revision · Latest " + latest.slice(0, 8)),
  ], [{ tip: review.tip, base: review.base, partial: false, ...(citations && { citations }) }, review.tip, true, true, 0, true]);
}

const pane = () => find("#pane-chat");

async function showChat() {
  if (!await pane().isVisible()) await click('[data-pane-toggle="chat"]');
  await pane().waitFor();
}

async function chatAboutText() {
  at("Cite selected review text in the private Chat and ask about it");
  await selectInSummary(page, selection);
  const pill = find("[data-dive-pill]");
  await pill.waitFor();
  check("A selection offers Comment, Cite and Note, and no longer Learn",
    await Promise.all(["Comment", "Cite", "Note", "Learn"].map(name => pill.getByText(name, { exact: true }).count())), [1, 1, 1, 0]);
  await shot("selection", "Comment, Cite and Note on selected review text");
  await click("[data-pill-cite]");
  const words = find("[data-chat-citation] textarea");
  await words.fill(citeNote);
  await shot("citation", "An optional comment on the cited words before they join the message");
  await words.press("Enter");
  await pane().locator("[data-chat-editor] [data-chat-quote]").filter({ hasText: selection }).waitFor();
  await page.waitForFunction(() => document.activeElement?.matches("[data-chat-editor]"));
  await page.keyboard.type(chatQuestion);
  check("Chat opens beside the review, marked private, with the citation ready to send", [
    await pane().locator("[data-chat-private]").isVisible(),
    (await pane().locator("[data-chat-editor]").innerText()).includes(chatQuestion),
    await pane().getByRole("button", { name: "Send to private chat" }).isEnabled(),
  ], [true, true, true]);
  await noDelivery("Citing words and drafting a message start no session");
  await shot("draft", "The cited words and a question in the Chat message box");
  await mutate("/chat", () => page.keyboard.press("Enter"));
  const run = await delivery("Chat question", ["> " + selection, citeNote, chatQuestion], chatAnswer);
  check("The question runs as a private chat about this item", run.title, "Chat · Keep vehicle locations fresh");
  const answer = pane().locator("[data-chat-answer]");
  await answer.getByText(chatAnswer, { exact: true }).waitFor();
  const sent = await pane().locator("[data-chat-user]").innerText();
  check("Chat shows the cited words, the comment on them, the question and then the answer", [
    [selection, citeNote, chatQuestion].map(text => sent.includes(text)), await answer.count(),
    await pane().locator("[data-chat-editor]").innerText(),
  ], [[true, true, true], 1, ""]);
  await shot("answer", "A private answer in Chat below the cited question");
  check("A chat adds no review comment and nothing for the writer", [(await review.details()).chains.length, await pending()], [0, []]);
  await noDelivery("Reading the answer needs no further session");
}

async function chatAboutCode() {
  at("Cite a changed line, follow the answer to its source and turn its suggestion into a comment");
  await selectCode();
  await click("[data-pill-cite]");
  const words = find("[data-chat-citation] textarea");
  await words.fill(codeQuestion);
  await mutate("/chat", () => words.press("ControlOrMeta+Enter"));
  await delivery("Chat follow-up", ["Quoted from " + file + ":1", "> " + code, codeQuestion, chatQuestion, chatAnswer],
    codeAnswer + "\nREQUEST: " + suggestion);
  const answer = pane().locator("[data-chat-answer]").last();
  await answer.getByText("A separate limit would need a second constant.", { exact: false }).waitFor();
  check("The follow-up joins the same conversation and the suggestion stays out of the answer", [
    await pane().locator("[data-chat-user]").count(), await pane().locator("[data-chat-answer]").count(),
    (await answer.innerText()).includes(suggestion),
  ], [2, 2, false]);
  await answer.locator('[data-answer-link="src/polling.ts:1"]').click();
  await wait('[data-viewer-body][aria-label="src/polling.ts"] [data-new="1"][aria-current="location"]');
  check("The line the answer cites opens in the diff",
    await find('[data-viewer-body] [data-new="1"][aria-current="location"][data-diff-line]').textContent(), code);

  await pane().getByText("Suggested comment", { exact: true }).waitFor();
  check("A suggestion is only offered. Nothing is pending until the reader adds it",
    [await pane().getByText(suggestion, { exact: true }).isVisible(), await pending()], [true, []]);
  await pane().getByRole("button", { name: "Review comment" }).click();
  const draft = pane().getByRole("textbox", { name: "Pending comment" });
  check("The suggestion can be edited before it becomes a comment", await draft.inputValue(), suggestion);
  await shot("suggestion", "A suggested comment from Chat, editable before it joins the pending batch");
  await mutate("/chat", () => pane().getByRole("button", { name: "Add to pending" }).click());
  const receipt = pane().locator("[data-chat-receipt]");
  await receipt.filter({ hasText: "Pending" }).waitFor();
  const [n] = await pending();
  check("Only the suggested instruction became a comment for the writer",
    [(await details(n)).entries.map(e => [e.kind, e.text]), (await receipt.innerText()).includes("Comment " + n)], [[["request", suggestion]], true]);
  await noDelivery("Adding the suggestion to pending starts no work");
  await mutate("/actions", () => receipt.getByRole("button", { name: "Undo" }).click());
  await receipt.filter({ hasText: "Withdrawn" }).waitFor();
  check("Undo takes the comment back out of the pending batch", await pending(), []);
  await click("[data-viewer-close]");
  await noDelivery("Following the citation and undoing the comment send nothing");
}

async function restart() {
  at("Restart the service and reopen the review");
  await page.goto("about:blank");
  await server.close();
  // Retain the bridge's complete delivery history across the SQLite restart.
  server = await start(home, server.bridge);
  ui = uiClient(server);
  review = attach(server, home, repo, review);
  await page.goto(server.url);
  await openItem();
  await showChat();
  await pane().locator("[data-chat-answer]").first().getByText(chatAnswer, { exact: true }).waitFor();
  const said = await pane().locator("[data-chat-user]").allInnerTexts();
  check("Both chat questions and their answers are still there after a restart", [
    said.length, said[0].includes(chatQuestion), said[1].includes(codeQuestion), await pane().locator("[data-chat-answer]").count(),
  ], [2, true, true, 2]);
  await wait('[data-verdict-bar] [aria-label="Unpark"][aria-pressed=true]');
  await wait("[data-guide-revisit]");
  const guide = await find("[data-guide-progress]").innerText();
  check("The guide counts the parked item and its notes without revealing their text. The item keeps the reason", [
    ["1 parked", "2 notes"].map(s => guide.includes(s)), [note, codeNote, reminder].some(s => guide.includes(s)),
    (await find("[data-parked-reminder]").innerText()).includes("Ask someone"),
  ], [[true, true], false, true]);
  await click("[data-activity-open]");
  await click('[data-progress-tab="status"]');
  const parked = find("[data-revisit-item]").filter({ hasText: note });
  await parked.waitFor();
  check("Review status keeps the item parked with its personal note", await parked.getByText(/Parked\s*2 private notes/).isVisible(), true);
  check("A private question stays attached after reopening the review", await parked.locator("[data-status-reminder]").innerText(), "Ask someone · " + reminder);
  check("Both original notes retain their own source, text and revision", await parked.locator("[data-status-note]").evaluateAll(nodes =>
    nodes.map(n => [n.querySelector("blockquote")?.innerText, n.querySelector("p.whitespace-pre-wrap")?.innerText, n.querySelector("code")?.innerText])),
    [[selection, note, review.tip.slice(0, 8)], [code, codeNote, review.tip.slice(0, 8)]]);
  await shot("parked", "The parked item, selected passage and saved reminder after a restart");
  await click('[data-status-note="1"] [data-status-note-edit]');
  await wait("[data-private-note]");
  check("Edit note in Status selects the specific code note rather than the first note",
    [await find("[data-private-note] textarea").inputValue(), await find("[data-note-source] blockquote").innerText()],
    [codeNote, code]);
  await page.keyboard.press("Escape");
  await hidden("[data-private-note]");
  await parked.waitFor();
  await click('[data-status-note="1"] [data-status-note-origin]');
  await hidden("[data-review-status]");
  const codeRow = find('[data-viewer="diff"] [data-diff-line][data-new="1"]');
  await codeRow.waitFor();
  check("The selected code note opens its actual changed line", (await codeRow.innerText()).includes(code), true);
  await click("[data-viewer-close]");
  await click("[data-guide-revisit]");
  await page.waitForFunction(() => document.activeElement?.hasAttribute("data-revisit-heading"));
  await click('[data-status-note="0"] [data-status-note-origin]');
  await hidden("[data-review-status]");
  await page.waitForFunction(() => CSS.highlights.has("note"));
  check("Returning to the prose note highlights its unique passage without making a new selection",
    await page.evaluate(() => [String([...CSS.highlights.get("note")][0]), String(document.getSelection())]), [selection, ""]);
  await shot("returned-note", "The original passage highlighted after following a private note from the guide");
  await noDelivery("Reopening the chat, the private notebook, the selection and the code starts no session");
  // The rest reads conversations in the margin beside the item, which needs the width Chat takes.
  await showChat();
  await pane().getByRole("button", { name: "Close chat" }).click();
  await pane().waitFor({ state: "hidden" });
}

const card = (n) => `[data-chain-card="${n}"]`;
const row = (n) => `[data-comment-row="${n}"]`;
const pending = async () => (await review.view()).rounds.open.map((request) => request.chain);
const details = async (n) => (await review.details()).chains.find((chain) => chain.n === n);
const change = "Please reduce the maximum interval to 240 seconds.";
const later = "Add a test for intervals above four minutes.";

async function comment(scope, text, route, { readOnly = false, screenshot, writerOnly = false } = {}) {
  await find(scope + " [data-chain-words]").fill(text);
  if (writerOnly) {
    // Once a conversation holds a request, its box only adds to the pending batch.
    await find(scope).getByText("For the writer · Send when ready", { exact: true }).waitFor();
    check("“" + text + "” can only join the pending batch", await find(scope + " [data-send-now]").count(), 0);
    const result = await mutate("/conversation", () => click(scope + " [data-add-pending]"));
    check("Server route for “" + text + "”", result.route.kind, route);
    return result.chain;
  }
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

async function linkReminder(reason, chain, entry) {
  await click("[data-reminder-open]");
  await click("[data-reminder-reason]");
  await click(`[data-reason="${reason}"]`);
  await click("[data-reminder-thread]");
  const option = find(`[data-link-chain="${chain}"][data-link-seq="${entry.seq}"]`);
  check("The " + reason + " picker identifies the exact message", (await option.innerText()).includes(entry.text), true);
  await option.click();
  await find("[data-reminder-context]").getByText(entry.text, { exact: true }).waitFor();
  await click("[data-reminder-save]");
  await hidden("[data-reminder-form]");
  const expected = { reason, chain, seq: entry.seq, text: reminder };
  check("Saving the " + reason + " reminder retains its private text and message sequence", (await saved("park")).reminder, expected);
  return expected;
}

async function citedQuestion(diff) {
  const label = diff ? "Code question" : "Text question";
  at(label + " from an exact selection");
  const quote = diff ? code : selection;
  const question = diff ? "Does this include exactly 300 seconds?" : "How much shorter is the longest interval?";
  const answer = diff ? "Yes. The check on line 4 accepts 300 seconds. See `src/polling.ts:1`." : "The maximum drops from fifteen minutes to five, a reduction of ten minutes.";
  const n = await askFromNote(diff ? 1 : 0, question, {
    preview: async (saved) => {
      const source = await find("[data-feedback-source]").innerText();
      check(label + " previews the saved note with its own source",
        [await find("[data-feedback-text]").inputValue(), [quote, review.tip.slice(0, 8)].map(s => source.includes(s))], [saved, [true, true]]);
      await find("[data-feedback-text]").fill(question);
      await noDelivery(label + " sends nothing while the preview is edited");
      await shot(diff ? "code-question" : "promotion", "Edited words from a private note before the reviewer chooses Ask read-only");
    },
    body: body => check(label + " sends only the edited words and the note's source", body, {
      access: "read-only", text: question, seen: { tip: review.tip, base: review.base },
      about: diff ? { kind: "diff", item, diff: { file, lines: { side: "after", from: 1, to: 1 } }, quote }
        : { kind: "section", item, section: "summary", quote },
    }),
  });
  if (!diff) {
    const ask = (await details(n)).entries[0];
    await linkReminder("waiting", n, ask);
    await find("[data-parked-reminder]").getByText(question, { exact: false }).waitFor();
    check("The linked question is still waiting before FakeRuntime answers",
      [await find("[data-reminder-link]").innerText(), (await details(n)).entries.map(e => e.kind)], ["Open message", ["ask"]]);
  }
  await delivery(label, [question, "> " + quote, file], answer);
  const chain = await details(n);
  const { origin, anchor, entries } = chain;
  check(label + " keeps its original source", [origin.exact, origin.excerpt, origin.base, origin.tip, anchor.item, anchor.kind, anchor.diff ?? anchor.section],
    [true, quote, review.base, review.tip, item, diff ? "diff" : "section", diff ? { file, lines: { side: "after", from: 1, to: 1 } } : "summary"]);
  check(label + " answers exactly the selected question", [entries.map((e) => e.kind), chain.ask.answers[entries[1].seq]], [["ask", "reply"], [entries[0].seq]]);
  if (!diff) {
    await find("[data-parked-reminder]").getByText(answer, { exact: false }).waitFor();
    check("The same reminder now links to the private answer", await find("[data-reminder-link]").innerText(), "Open reply");
    await click("[data-reminder-link]");
    await find(card(n)).getByText(answer, { exact: true }).waitFor();
  }
  const inline = find(card(n));
  const marker = find(`[data-chain-marker="${n}"]`);
  await inline.or(marker).first().waitFor();
  if (!await inline.isVisible()) await marker.click();
  const rendered = answer.replaceAll("`", "");
  await inline.getByText(rendered, { exact: true }).waitFor();
  check(label + " inline conversation", await inline.locator("[data-chain-text]").allInnerTexts(), [question, rendered]);
  check(label + " stores the complete original reply", entries[1].text, answer);
  check(label + " inline origin and question link", [
    await inline.locator("[data-chain-quote]").innerText(), await inline.locator("[data-origin]").getAttribute("data-origin"),
    await inline.locator("[data-answer-to]").getAttribute("data-answer-to"),
  ], [quote, review.tip, String(entries[0].seq)]);
  await questionEvidence(label + " inline", inline, chain.ask.sources[entries[1].seq], review.tip, diff ? cited : undefined);
  await checkChat(label + " inline", inline);
  await dismissNotice();
  await inline.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await shot(diff ? "code-answer" : "text-answer", label + " with the private answer at its source");
  if (diff) {
    await inline.locator('[data-answer-link="src/polling.ts:1"]').click();
    await wait('[data-viewer-body][aria-label="src/polling.ts"] [data-new="1"][aria-current="location"]');
    check("The verified citation opens exactly the code the answer referred to",
      await find('[data-viewer-body] [data-new="1"][aria-current="location"][data-diff-line]').textContent(), code);
    const citedLine = inline.locator('[data-answer-link="src/polling.ts:1"]');
    await citedLine.waitFor();
    check("The answer remains in view after its margin collapses to open the source", await citedLine.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + 3, r.top + 4));
    }), true);
    await shot("answer-source", "Reading the checked line beside the original question and its answer");
    await click("[data-viewer-close]");
    await openCard(n);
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
    await message.locator("[data-question-back]").press("Enter");
    check("The answer link returns to the question within this message only", [
      await message.locator("[data-message-entry]:focus").getAttribute("data-message-entry"),
      (await message.locator("[data-message-log]").innerText()).split(question).length - 1,
    ], [String(first), 1]);
    const chain = await details(n);
    await questionEvidence("Messages for “" + quote + "”", message, chain.ask.sources[chain.entries[1].seq], review.tip,
      n === diff.n ? cited : undefined);
    await checkChat("Messages for “" + quote + "”", message);
    if (n === diff.n) check("The same checked citation is available in Messages",
      await message.locator('[data-answer-link="src/polling.ts:1"]').isVisible(), true);
    check("Messages matches the inline transcript for “" + quote + "”", await message.locator("[data-message-entry] p").allInnerTexts(),
      n === diff.n ? [question, answer.replaceAll("`", ""), change] : [question, answer]);
  }
  await dismissNotice();
  await find(row(diff.n)).evaluate(el => el.scrollIntoView({ block: "end" }));
  await focusedShot("messages", "Two conversations with matching citations, answers and a pending follow-up",
    find(row(text.n) + " [data-comment-quote]"), find(row(diff.n)).getByText(change, { exact: true }));
  await click(row(diff.n) + " [data-comment-open]");
  await find(card(diff.n)).getByText(change, { exact: true }).waitFor();
  if (await find(card(diff.n) + " [data-chain-close]").isVisible()) await click(card(diff.n) + " [data-chain-close]");
}

async function dismissNotice() {
  // Answer notifications can cover the composer in the right margin.
  const close = find("[data-toast-close]").last();
  if (await close.isVisible()) await close.click();
}

async function openCard(n) {
  const inline = find(card(n));
  const marker = find(`[data-chain-marker="${n}"]`);
  await inline.or(marker).first().waitFor();
  if (!await inline.isVisible()) await marker.click();
  await inline.waitFor();
  return inline;
}

// The comment box on an item is for the writer. A private question about the review starts
// from a saved note: preview it, edit the words and choose Ask read-only.
async function askFromNote(index, words, { preview, body } = {}) {
  await click("[data-item-note]");
  await click("[data-note-picker]");
  await click(`[data-note-index="${index}"]`);
  await hidden(`[data-note-index="${index}"]`);
  const field = find("[data-private-note] textarea");
  const original = await field.inputValue();
  await click("[data-promote-note]");
  await preview?.(original);
  await find("[data-feedback-text]").fill(words);
  const result = await mutate("/conversation", () => click("[data-promote-confirm]"), body);
  check("Ask read-only starts a question for “" + words + "”", result.route.kind, "investigate");
  await hidden("[data-feedback-preview]");
  check("Asking “" + words + "” leaves the note as it was", await field.inputValue(), original);
  await page.keyboard.press("Escape");
  await hidden("[data-private-note]");
  return result.chain;
}

// A reply goes to the session that gave the earlier answer. No second session starts.
async function followUp(label, run, required, answer) {
  await server.service.idle();
  const { started, sent } = server.bridge;
  check(label + " reuses the private session exactly once",
    [started.length, sent.length, sent.at(-1)?.thread === run.thread], [observations.length, followUps.length + 1, true]);
  const prompt = sent.at(-1).message;
  const has = s => prompt.includes(s);
  const summary = {
    purpose: label, requiredTextPresent: required.every(has),
    containsPrivateNote: privateNotes.some(has), containsChatMaterial: privateChat.some(has),
    containsUnrelatedConversation: privateConversations.some(has), sensitive: sensitive.test(prompt),
  };
  followUps.push(summary);
  check(label + " is read-only and excludes private material", summary, {
    purpose: label, requiredTextPresent: true, containsPrivateNote: false, containsChatMaterial: false,
    containsUnrelatedConversation: false, sensitive: false,
  });
  await server.respond(run.thread, answer);
}

async function decisions() {
  at("Ask a private question from a note and reply to its answer");
  const first = "Is the comparison inclusive?";
  const answer = "The inclusive comparison permits exactly five minutes.";
  const n = await askFromNote(0, first);
  const run = await delivery("Private question", [first, "> " + selection], answer);
  const status = await openCard(n);
  await status.getByText(answer, { exact: true }).waitFor();
  await status.getByText("Answered privately", { exact: true }).waitFor();
  await dismissNotice();
  check("An answered question needs no decision and changed no code", [
    await status.locator("[data-clarification-reply], [data-clarification-dismiss]").count(),
    await status.locator("[data-reply-impact]").allInnerTexts(), await pending(),
  ], [0, ["No code changes"], []]);

  at("A reply that mixes a change with a question needs a decision before approval");
  const mixed = "Change the limit to 90 seconds. What happens to slower vehicles?";
  const question = "Should I change the limit or explain the effect on slower vehicles?";
  check("The reply stays in the same conversation", await comment(card(n), mixed, "clarify", {
    screenshot: ["clarify", "A mixed reply asks for clarification before any change"],
  }), n);
  await followUp("Decision required", run, [mixed, "[needs decision]"], question + "\n[needs decision]");
  const reply = status.locator("[data-clarification-reply]");
  await reply.waitFor();
  await dismissNotice();
  const clarification = status.locator("[data-chain-seq]").filter({ hasText: question });
  check("The clarification waits for the reader and queues no change", [
    await status.locator("[data-message-outcome]").innerText(), await clarification.locator("[data-reply-impact]").innerText(),
    await clarification.locator("[data-chain-head] span").first().innerText(), await status.locator("[data-chain-approve]").count(), await pending(),
  ], ["Needs your reply", "Read-only · No change requested", "Clarification", 0, []]);
  await clarification.evaluate(el => el.scrollIntoView({ block: "center" }));
  await focusedShot("decision", "Only the unanswered decision offers Reply and Dismiss", clarification, reply, status.locator("[data-clarification-dismiss]"));

  at("Try item approval in the window and directly against the running server");
  const approve = "[data-verdict-bar] [data-approve]";
  await click(approve);
  const blocked = find("[data-approval-blocked]");
  const feedback = blocked.locator(`[data-review-feedback="${n}"]`);
  await feedback.waitFor();
  check("Approval points only to the clarification and offers no bypass", [
    await blocked.locator("[data-review-feedback]").count(), await feedback.innerText(), await blocked.locator("[data-confirm-approval]").count(),
  ], [1, "Needs your reply\n" + question, 0]);
  await focusedShot("approval-blocked", "Item approval points to the exact unresolved clarification", blocked, feedback);
  const response = await fetch(server.origin + "/v1/ui/reviews/" + review.id + "/actions", {
    method: "POST", headers: { authorization: "Bearer " + server.uiToken, "content-type": "application/json" },
    body: JSON.stringify({ kind: "approve", item, expected: (await review.details()).decisionToken }),
  });
  const refusal = await response.json();
  check("The current decision token cannot bypass the server's clarification guard",
    [refusal.ok, refusal.error?.code, refusal.error?.message, (await review.details()).approval.state],
    [false, "invalid_action", "Reply to the clarification on this item or resolve it before approving.", "none"]);
  await feedback.click();
  await hidden("[data-approval-blocked]");
  // The conversation opens where its words are, with the reply box ready.
  const box = status.locator("[data-chain-words]");
  await status.locator("[data-chain-words]:focus").waitFor();
  check("Review feedback opens a reply to the clarification at its source",
    [await box.getAttribute("aria-label"), await box.inputValue(), await clarification.isVisible()], ["Reply to clarification", "", true]);
  await noDelivery("Opening approval and returning to the clarification send nothing");
  const words = "Keep the current limit. What happens to a 120-second interval?";
  const result = "Two minutes remains within the five-minute limit.";
  await box.fill(words);
  await focusedShot("reply", "The reply box sits under the decision it answers", clarification, box);
  await mutate("/conversation", () => status.locator("[data-send-now]").click(), body =>
    check("Reply submits only the new words to the selected conversation", body, { chain: n, access: "auto", text: words }));
  await followUp("Reply to the clarification", run, [words, "read-only"], result);
  await status.getByText("Answered privately", { exact: true }).waitFor();
  await dismissNotice();
  check("The reply settles the decision in the same conversation", [
    await status.locator("[data-chain-text]").allInnerTexts(),
    await status.locator("[data-clarification-reply], [data-clarification-dismiss]").count(), await pending(),
  ], [[first, answer, mixed, question, words, result], 0, []]);

  at("Read-only overrides an explicit edit, and a second clarification can be dismissed");
  const forced = "Remove the upper limit entirely.";
  const unchanged = "That would let every positive interval through. I have made no changes.";
  await comment(card(n), forced, "investigate", { readOnly: true, screenshot: ["read-only", "Read-only overrides an explicit edit request"] });
  await followUp("Forced read-only", run, [forced], unchanged);
  await status.getByText(unchanged, { exact: true }).waitFor();
  await dismissNotice();
  check("A read-only reply to an explicit edit queues no change",
    [await status.locator("[data-message-outcome]").innerText(), await pending()], ["Answered privately", []]);
  const second = "Change the interval to 60 seconds. What happens to battery life?";
  const clarify = "Do you want to change the limit or just investigate the impact on battery life?";
  await comment(card(n), second, "clarify");
  await followUp("Second clarification", run, [second], clarify + "\n[needs decision]");
  const dismiss = status.locator("[data-clarification-dismiss]");
  await dismiss.waitFor();
  await dismissNotice();
  const confirmation = status.locator("[data-clarification-confirmation]");
  await dismiss.click();
  check("Dismiss previews the exact unanswered decision", await confirmation.locator("blockquote").innerText(), clarify);
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await dismiss.waitFor();
  check("Cancel leaves the clarification outstanding", await status.locator("[data-message-outcome]").innerText(), "Needs your reply");
  await dismiss.click();
  await confirmation.evaluate(el => el.scrollIntoView({ block: "center" }));
  await focusedShot("dismiss", "Resolving without a reply requires confirmation", confirmation, confirmation.locator("[data-clarification-confirm]"));
  await mutate("/actions", () => confirmation.locator("[data-clarification-confirm]").click(), body =>
    check("Confirmation resolves only this conversation", body, { kind: "approve_chain", chain: n }));
  // A resolved conversation folds away to one line beside the item.
  await page.getByText("Resolved", { exact: true }).first().waitFor();
  check("Dismissal adds no reply and queues no change", [
    (await details(n)).entries.at(-1).text, await dismiss.count(), await pending(),
  ], [clarify, 0, []]);
  await noDelivery("Neither cancelling nor confirming dismissal contacts an agent");
  privateConversations.push(first, answer, mixed, question, words, result, forced, unchanged, second, clarify);

  await mutate("/actions", () => click(approve));
  await wait("[data-verdict-bar] [data-approved]");
  check("With every decision settled, approval succeeds", (await review.details()).approval.state, "approved");
  await mutate("/actions", () => click("[data-verdict-bar] [data-approved]"));
  await wait(approve);
  await noDelivery("Approving and undoing the verdict send no further messages");
}

async function newNotePicker(latest) {
  at("Choose a saved code note from a blank item note");
  await click("[data-item-note]");
  const field = find("[data-private-note] textarea");
  await click("[data-note-new]");
  check("New item note inherits neither selection nor saved text",
    [await field.inputValue(), await find("[data-note-source] blockquote").count()], ["", 0]);
  await click("[data-note-picker]");
  await click('[data-note-index="1"]');
  await hidden('[data-note-index="1"]');
  check("Selecting the second note from New note keeps its own text and source",
    [await field.inputValue(), await find("[data-note-source] blockquote").innerText()], [codeNote, code]);
  const source = await find("[data-note-source]").innerText();
  check("The note retains its original comparison when the code changes",
    [review.tip, review.base, latest].map(sha => source.includes(sha.slice(0, 8))), [true, true, true]);
  await page.keyboard.press("Escape");
  await hidden("[data-private-note]");
}

async function checkSendPreviews(sharedWords) {
  const preview = async (scope, label) => {
    const target = scope + " [data-shared-questions]";
    await wait(target);
    check(label + " keeps the conversation folded", await find(target).evaluate(el => el.open), false);
    await click(target + " summary");
    await wait(target + " ol");
    check(label + " previews exactly the messages shown in Requests", await find(target + " li p").allTextContents(), sharedWords);
  };
  check("Send identifies the private context before opening Requests", await find("[data-send-private]").innerText(), "+ " + sharedWords.length + " private");
  await click("[data-rounds-menu]");
  await wait("[data-rounds-popup]");
  await preview("[data-rounds-popup]", "Send menu");
  await shot("send-sharing", "Writer context beside Send in the pending batch");
  await noDelivery("Inspecting the batch in Send starts nothing");
  await mutate("/advice", () => click("[data-plan-first]"));
  const planner = await observeStart("Plan the pending request", [change], false);
  check("The planner receives neither the private messages nor the draft",
    [...sharedWords, later].some(s => planner.message.includes(s)), false);
  await server.respond(planner.thread, "Check the boundary and add a regression test.");
  await wait("[data-batch-plan] textarea:read-write");
  await preview("[data-batch-plan]", "Send with plan");
  await shot("plan-sharing", "Writer context below the editable plan");
  await find("[data-batch-plan]").getByRole("button", { name: "Cancel" }).click();
  await hidden("[data-batch-plan]");
  await noDelivery("Cancelling a plan starts no writer");
}

async function rounds(text, diff) {
  at("Guard the pending batch and send only the original request");
  const request = (await details(diff.n)).entries.find(e => e.kind === "request");
  const pinned = await linkReminder("feedback", diff.n, request);
  await find("[data-parked-reminder]").getByText("Send the pending request", { exact: false }).waitFor();
  check("A private answer does not satisfy a linked change request", await find("[data-reminder-link]").innerText(), "Open message");
  const reply = card(diff.n);
  const words = find(reply + " [data-chain-words]");
  await openCard(diff.n);
  await words.fill(later);
  await wait(reply + " [data-add-pending]");
  await words.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await click("[data-rounds-menu]");
  await wait("[data-rounds-popup]");
  check("Only the pending request appears in the send menu", await find("[data-round-words]").allInnerTexts(), [change]);
  await shot("pending", "The send menu excludes a second request still in the composer");
  const sharing = `[data-rounds-popup] [data-round-row="${diff.n}"] [data-shared-questions]`;
  check("Shared private messages stay folded by default", await find(sharing).evaluate(el => el.open), false);
  await click(sharing + " summary");
  await wait(sharing + " ol");
  const sharedWords = await find(sharing + " li p").allTextContents();
  await page.keyboard.press("Escape");
  await hidden("[data-rounds-popup]");
  await noDelivery("The new draft and pending batch have not been dispatched");
  await checkSendPreviews(sharedWords);
  scriptPlanner(server.bridge);
  await mutate("/actions", () => click("[data-send-changes]"));
  const routing = await observeStart("Assignment planning", [change, file], false);
  check("The planner receives only the request, without private questions or drafts",
    [text.question, text.answer, diff.question, diff.answer, later].some(s => routing.message.includes(s)), false);
  const writer = await delivery("Sent round", [change, file]);
  const firstRound = (await details(diff.n)).entries.at(-1).round;
  check("Sending takes only the single pending change", [firstRound, await pending()], [1, []]);
  check("The writer prompt omits private conversations and the later draft",
    [text.question, text.answer, diff.question, diff.answer, later].some((s) => writer.message.includes(s)), false);
  at("Add a later request on the same chain while the simulated writer is still active");
  // A conversation folds to a margin marker while its writer is working.
  await click(`[data-chain-marker="${diff.n}"][data-chain-state="working"]`);
  check("Sending the round keeps the unsent follow-up draft", await words.inputValue(), later);
  const n = await comment(reply, later, "change", { writerOnly: true });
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
  check("The pending preview matches the private messages the writer can read",
    sharedWords, agentView.rounds.chains[0].entries.slice(0, -1).map(e => e.text));
  check("The writer cannot read later requests or unrelated private content",
    [later, ...privateNotes, ...privateChat, ...privateConversations, text.question, text.answer].some((s) => context.includes(s)), false);
  await dismissNotice();
  await click("[data-rounds-menu]");
  await wait('[data-underway-round="1"]');
  check("The menu separates underway and pending changes", [
    await find("[data-underway-round] [data-round-words]").allInnerTexts(),
    await find("[data-round-group] [data-round-words]").allInnerTexts(),
  ], [[change], [later]]);
  await shot("rounds", "Round one in progress and the next request still pending");
  check("No provider changed the checkout", review.checkout(), [review.tip, ""]);
  await page.keyboard.press("Escape");
  await hidden("[data-rounds-popup]");
  await find("[data-parked-reminder]").getByText("Change in progress · " + change, { exact: false }).waitFor();
  await click("[data-reminder-open]");
  const contextBox = find("[data-reminder-context]");
  await contextBox.getByText(change, { exact: true }).waitFor();
  check("A second request on the same chain leaves the original sequence selected", [
    (await saved("park")).reminder, await find("[data-reminder-thread]").innerText(), (await contextBox.innerText()).includes(later),
  ], [pinned, "This item · " + change, false]);
  await click("[data-reminder-thread]");
  const options = find(`[data-link-chain="${n}"]`);
  await options.first().waitFor();
  check("The picker distinguishes both requests and excludes the private question",
    await options.evaluateAll(nodes => nodes.map(node => [Number(node.dataset.linkSeq), node.innerText])),
    [...requests].reverse().map(e => [e.seq, "This item · " + e.text]));
  await shot("linked", "Two requests in one conversation, with the original change still selected");
  await page.keyboard.press("Escape");
  await options.first().waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  await hidden("[data-reminder-form]");
  return { writer, pinned };
}

async function inspectFix({ writer, pinned }) {
  at("Record a fixture fix and open the exact patch from its author reply");
  const fixed = "export const maximumInterval = 240;";
  const body = readFileSync(join(repo, file), "utf8");
  write(repo, file, body.replace(code, fixed));
  const n = pinned.chain;
  const sha = commit(repo, "Reduce the polling interval\n\nReview-Comment: " + review.id + "/" + n);
  const text = "Reduced the upper bound to four minutes.";
  const result = await server.service.reply(review.id, { thread: writer.thread, chain: n, text });
  check("The simulated writer answered the sent request", result.ok, true);
  server.bridge.finish(writer.thread);
  // The coordinator needs two consecutive idle readings to settle an unnamed run.
  for (let i = 0; i < 2; i++) {
    await server.service.pollRounds();
    await server.service.idle();
  }
  const view = await ui.act(review.id, { kind: "check" });
  const request = view.coordination.assignments.flatMap(a => a.requests).find(r => r.chain === n && r.seq === pinned.seq);
  const chain = await details(n);
  const reply = chain.entries.at(-1);
  check("The original request alone owns the commit, actual changed path and reply", [
    view.git.tipSha, request.outcome, request.commits, request.commitFiles, request.replySeq, reply.by.kind, reply.text,
    chain.entries.filter(e => e.kind === "request" && e.round === null).map(e => e.text),
  ], [sha, "changed", [sha], { [sha]: [file] }, reply.seq, "author", text, [later]]);
  await find("[data-parked-reminder]").getByText("Check the fix · " + text, { exact: false }).waitFor();
  check("The reminder still points at the answered request while the next remains pending",
    [(await saved("park")).reminder, await pending(), await find("[data-reminder-link]").innerText()], [pinned, [n], "Open reply"]);
  await dismissNotice();
  await click("[data-reminder-link]");
  const inline = find(card(n));
  const changed = inline.locator(`[data-chain-seq="${n}-${reply.seq}"] [data-changed-in="${sha}"]`);
  await changed.waitFor();
  const fixer = view.sessions.find(s => s.thread === reply.by.thread && s.role === "fix");
  check("A change reply links to the session that made the commit", [
    !!fixer, await inline.locator(`[data-chain-seq="${n}-${reply.seq}"] [data-reply-session]`).getAttribute("data-reply-session") === fixer?.key,
  ], [true, true]);
  await questionEvidence("Earlier private answer after the fix", inline, chain.ask.sources[chain.entries[1].seq], sha, cited);
  const refs = inline.locator("[data-answer-references]");
  await refs.locator("summary").click();
  check("An earlier answer keeps the original code and offers no stale line jump", [
    await refs.locator("[data-answer-excerpt]").innerText(), await inline.locator("[data-answer-link]").count(),
    await refs.locator("[data-answer-file]").innerText(), (await refs.innerText()).includes(review.tip.slice(0, 8)),
  ], [code, 0, "Open current file", true]);
  await refs.evaluate(el => el.scrollIntoView({ block: "center" }));
  await shot("answer-earlier", "Original cited lines preserved at their revision after the branch moves");
  await refs.locator("summary").click();
  const author = inline.locator(`[data-chain-seq="${n}-${reply.seq}"]`);
  const follow = chain.entries.find(e => e.kind === "request" && e.round === null);
  check("Each reply reports its own impact and targets only the question or sent request", [
    await inline.locator("[data-reply-impact]").allInnerTexts(),
    await inline.locator("[data-answer-to]").evaluateAll(nodes => nodes.map(node => Number(node.dataset.answerTo))),
    await author.locator("[data-answer-to]").getAttribute("data-answer-to"),
    await inline.locator(`[data-chain-seq="${n}-${follow.seq}"] [data-chain-head]`).getByText("Change request · Pending").isVisible(),
    await inline.locator("[data-message-outcome]").innerText(),
  ], [["No code changes", "Committed locally"], [chain.entries[0].seq, pinned.seq], String(pinned.seq), true, "Pending review"]);
  check("The delayed writer reply still quotes its exact earlier request above the patch",
    (await author.locator("[data-answer-to]").innerText()).includes(request.text), true);
  check("Only the author reply links the changed file", [
    await inline.locator("[data-changed-in]").count(), await changed.locator("[data-file-history]").innerText(),
  ], [1, "View patch · 1 file"]);
  await changed.scrollIntoViewIfNeeded();
  await focusedShot("fix", "The original private answer and the later fix identify different commits",
    inline.locator("[data-reply-impact]").first(), inline.getByText(later, { exact: true }), author.locator("[data-reply-impact]"), changed);
  await changed.locator("[data-file-history]").click();
  await wait("[data-history-body]");
  check("Patch opens on the linked commit, file and actual before and after lines", [
    await find('[data-history-commit][aria-current="true"]').getAttribute("data-history-commit"),
    await find("[data-history]").getByText(file, { exact: true }).isVisible(),
    await find('[data-history-body] [data-row="del"] [data-diff-line]').allTextContents(),
    await find('[data-history-body] [data-row="add"] [data-diff-line]').allTextContents(),
  ], [sha, true, [code], [fixed]]);
  // A modal can cover or replace the whole workspace. A split must not leave
  // fragments of the underlying actions along either edge of the patch.
  check("File history leaves no partial header or verdict controls", await find("[data-history]").evaluate(sheet => {
    const panel = sheet.getBoundingClientRect();
    return [...document.querySelectorAll("[data-topbar] button, [data-verdict-bar] button")].filter(button => {
      if (!button.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
      const r = button.getBoundingClientRect();
      const overlap = Math.min(panel.right, r.right) - Math.max(panel.left, r.left);
      return r.bottom > panel.top && r.top < panel.bottom && overlap > 1 && overlap < r.width - 1;
    }).map(button => button.getAttribute("aria-label") || button.innerText);
  }), []);
  await shot("patch", "The selected commit shows the four-minute fix in isolation");
  await page.keyboard.press("Escape");
  await hidden("[data-history]");
  await changed.locator("[data-file-history]:focus").waitFor();
  check("Returning to View patch leaves Review fix unobstructed", await author.locator("[data-preview-fix]").evaluate(button => {
    const r = button.getBoundingClientRect();
    return [...document.querySelectorAll('[role="tooltip"]')].every(hint => {
      const h = hint.getBoundingClientRect();
      return h.right <= r.left || h.left >= r.right || h.bottom <= r.top || h.top >= r.bottom;
    });
  }), true);
  // A marker's floating card is removed when the window grows a comment
  // rail. The open patch and its return destination must outlive that card.
  const originalSize = page.viewportSize();
  await page.setViewportSize({ width: 1100, height: 720 });
  const marker = find(`[data-chain-marker="${n}"]`).first();
  await marker.waitFor();
  const patch = changed.locator("[data-file-history]");
  if (!await patch.isVisible()) await marker.click();
  await patch.click();
  await wait("[data-history-body]");
  await page.setViewportSize(originalSize);
  await wait(`[data-chain-margin] [data-margin-chain="${n}"]`);
  check("Resizing to a margin keeps focus and the same patch", await find("[data-history]").evaluate(el =>
    [el.contains(document.activeElement), el.querySelector('[data-history-commit][aria-current="true"]')?.dataset.historyCommit]
  ), [true, sha]);
  await page.keyboard.press("Escape");
  await hidden("[data-history]");
  await changed.locator("[data-file-history]:focus").waitFor();
  await noDelivery("Reading the reply and inspecting its patch do not send the later request");
  check("Patch navigation leaves the fixture clean", review.checkout(), [sha, ""]);
  return sha;
}

async function partialAnswer(diff) {
  at("Ask against a comparison with a withheld file");
  // A harmless sentinel triggers the app's normal exclusion by filename.
  const withheld = ".env.fixture";
  const sentinel = "MAP_STYLE=synthetic-midnight";
  write(repo, withheld, sentinel + "\n");
  const tip = commit(repo, "Add local map preferences");
  await ui.act(review.id, { kind: "check" });
  await page.goto(server.url);
  await openItem();
  const question = "What is the new upper bound in minutes?";
  const n = await askFromNote(0, question);
  const answer = "The updated maximum is four minutes.";
  const run = await delivery("Partial context", [question], answer, tip);
  const chain = await details(n);
  const reply = chain.entries.at(-1);
  await openCard(n);
  const entry = find(`[data-chain-seq="${n}-${reply.seq}"]`);
  await entry.getByText(answer, { exact: true }).waitFor();
  const patch = readFileSync(join(run.cwd, ".review-source", "change.diff"), "utf8");
  check("The withheld file and its contents stay out of the source copy, patch and prompt", [
    existsSync(join(run.cwd, file)), existsSync(join(run.cwd, withheld)), patch.includes(file),
    patch.includes(sentinel), run.message.includes(sentinel),
  ], [true, false, true, false, false]);
  check("An incomplete answer names its actual revision and warns that code was unavailable", [
    await verifiedSource("Partial context", entry, chain.ask.sources[reply.seq]), await entry.locator("[data-answer-on]").getAttribute("data-answer-on"),
    await entry.locator("[data-answer-partial]").innerText(),
  ], [{ tip, base: review.base, partial: true }, tip, "Partial context · Some code was unavailable"]);
  await dismissNotice();
  await entry.scrollIntoViewIfNeeded();
  await shot("partial", "An answer based on a limited read-only copy flags missing context");
  await showChat();
  await pane().locator("[data-chat-answer]").first().waitFor();
  check("Chat marks both earlier answers as written about earlier code, and offers no jump to a line that has moved", [
    (await pane().getByText("Earlier code", { exact: false }).count()), await pane().locator("[data-answer-link]").count(),
  ], [2, 0]);
  await shot("chat-earlier", "Earlier chat answers marked once the branch has moved");
  await noDelivery("Reopening Chat after the branch moved asks nothing again");
  check("The final private question leaves the later change pending and the fixture untouched",
    [await pending(), review.checkout()], [[diff.n], [tip, ""]]);
}

try {
  server = await start(home);
  review = await prepare(server, home, temp);
  ui = uiClient(server);
  // Older clients saved one free-form string, without per-selection metadata.
  await ui.call("POST", workspace(), { kind: "note", item, value: legacy });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 920 }, colorScheme: "light", reducedMotion: "reduce" });
  page.setDefaultTimeout(8000);
  await page.route("**/*", route => {
    if (new URL(route.request().url()).origin === server.origin) return route.continue();
    errors.push("Unexpected request outside the offline fixture");
    return route.abort();
  });
  page.on("pageerror", (e) => errors.push(clean(e.message)));
  await page.goto(server.url);
  await openItem();
  await legacyPreview();
  await noteAndPark();
  await chatAboutText();
  await chatAboutCode();
  await restart();
  await decisions();
  const text = await citedQuestion(false);
  const diff = await citedQuestion(true);
  await messages(text, diff);
  const sent = await rounds(text, diff);
  const latest = await inspectFix(sent);
  await newNotePicker(latest);
  await partialAnswer(diff);
  check("No note in any new session, and nothing from Chat outside Chat",
    observations.filter((r) => r.containsPrivateNote || (r.containsChatMaterial && !chatPurposes.includes(r.purpose))), []);
  check("Unrelated conversations stay out of every new session", observations.filter(r => r.containsUnrelatedConversation), []);
  check("No reply to a private conversation carried a note, the chat or another conversation",
    followUps.filter(r => r.containsPrivateNote || r.containsChatMaterial || r.containsUnrelatedConversation), []);
  await noDelivery("Every start and follow-up has been accounted for");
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
