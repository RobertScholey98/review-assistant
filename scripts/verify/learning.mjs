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
const suggested = "How does the upper bound work?";
const free = "What happens at exactly five minutes?";
const revisionNote = "Show the boundary with two examples.";
const passage = "The maximum interval is measured in seconds. Longer intervals are rejected.";
const revised = "At 300 seconds the check passes. At 301 seconds it fails.";
const lower = "The interval must also be positive.";
const lowerNote = "Explain whether zero is allowed.";
const draft = "Could an overnight route need a different limit?";
const draftComment = "Compare the midnight shift.";
const custom = "Why would the last map position be stale?";
const generalAnswer = "The validator caps the gap between location reports at five minutes.";
const customAnswer = "The map keeps the previous position until the vehicle reports again.";
const privateLearning = [
  suggested, free, revisionNote, passage, "Longer intervals are rejected.", revised, "How polling is limited",
  lower, lowerNote, draft, draftComment, custom, generalAnswer, customAnswer,
];
const privateConversations = [];
const checks = [], files = [], errors = [], observations = [], followUps = [];
const report = {
  checks, files, errors,
  simulatedProvider: {
    description: "In-process FakeRuntime. Scripted read-only responses. A scripted writer reply follows a commit in the disposable fixture. No providers or runtime processes launched.",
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
    containsLearnMaterial: privateLearning.some(has), simulatedAnswer: !writer,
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

async function startExplanation(text, answer) {
  const general = text === "";
  const label = general ? "General explanation" : "Custom question";
  at(label + " from a fresh selection");
  const quote = general ? "polling intervals" : "above 300 seconds";
  await selectInSummary(page, quote);
  const { learn: n } = await mutate("/learn", () => click("[data-pill-dive]"));
  const questions = ["Which intervals pass?", "What changed for drivers?"];
  await delivery(label + " suggestions", [quote], { questions });
  await wait('[data-learn-suggestion="1"]');
  const words = find("[data-learn-words]");
  const explain = find("[data-learn-ask]");
  if (!general) await words.fill(text);
  check(label + " can start without choosing a suggestion", [await words.inputValue(), await explain.isEnabled()], [text, true]);
  if (general) await focusedShot("general", "Leave the question blank to explain the selection",
    find("[data-learn-scroll] p"), words, explain);
  const path = "/v1/ui/reviews/" + review.id + "/learn/" + n;
  await mutate(path, () => explain.click(), body => check(label + " submits the exact first question", body,
    { kind: "ask", text, quotes: [] }));
  if (general) {
    const writing = find('[data-learn-question="working"]');
    await writing.getByText(/You can close Learn/).waitFor();
    await focusedShot("writing", "A general explanation can finish while Learn is closed", writing, find("[data-learn-scroll] h2"));
    await page.keyboard.press("Escape");
    await hidden("[data-learn-dialog]");
    await server.service.idle();
    const current = await ui.call("GET", path);
    check("Closing Learn leaves exactly one blank question running", [current.current, current.questions.map(q => [q.text, q.state.kind])],
      [null, [["", "working"]]]);
  }
  const run = await delivery(label, [quote, text || "They asked nothing in particular."], {
    title: general ? "Location reporting" : "Last known position",
    passages: [{ text: answer, citations: [] }],
  });
  check(label + " excludes unused suggestions", questions.some(q => run.message.includes(q)), false);
  check(label + " includes no material from other explanations",
    privateLearning.some(value => value !== text && run.message.includes(value)), false);
  if (general) {
    await click("[data-learn-library]");
    await click(`[data-learn-open="${n}"]`);
  }
  const body = find(`[data-learn="${n}"] [data-quote-body]`);
  await body.getByText(answer, { exact: true }).waitFor();
  const doc = await ui.call("GET", path);
  check(label + " has one saved answer on the selected words", [doc.source.about.quote, doc.questions.map(q => [q.text, q.state]),
    doc.revisions.length, await body.innerText(), await explain.isDisabled()], [quote, [[text, { kind: "done", revision: 1 }]], 1, answer, true]);
  await answerEvidence(label, find("[data-learn-dialog]"), doc.questions[0].read);
  await page.keyboard.press("Escape");
  await hidden("[data-learn-dialog]");
  await noDelivery(label + " needs no resubmission");
}

async function learnWholeItem() {
  at("Learn from the whole item without highlighting text");
  await page.evaluate(() => document.getSelection()?.removeAllRanges());
  await wait("[data-verdict-bar] [data-learn-new]");
  check("One Note action and one Learn action are available beside the reading controls",
    [await find("[data-item-note]").count(), await find("[data-learn-new]").count(),
      await find("[data-verdict-bar] [data-item-note], [data-verdict-bar] [data-learn-new]").count()], [1, 1, 2]);
  const { learn: n } = await mutate("/learn", () => click("[data-verdict-bar] [data-learn-new]"));
  const [tip] = review.checkout();
  await delivery("Whole item suggestions", ["Keep vehicle locations fresh", "polling intervals above 300 seconds"],
    { questions: ["Where is the polling interval checked?", "How does location freshness depend on polling?"] }, tip);
  await wait('[data-learn-suggestion="1"]');
  const doc = await ui.call("GET", "/v1/ui/reviews/" + review.id + "/learn/" + n);
  check("With no selection the whole item is attached to the current revision",
    [doc.source.about, doc.source.origin.tip, doc.questions.length, await find("[data-learn-words]").inputValue()],
    [{ kind: "item", item }, tip, 0, ""]);
  await shot("whole", "Choosing Learn with nothing selected starts with the whole item and optional questions");
  await page.keyboard.press("Escape");
  await hidden("[data-learn-dialog]");
  await noDelivery("Closing the suggestion picker sends no question or request");
}

async function showDifference(first, second, restarted) {
  const p = first.current.document.passages[0].id;
  const label = restarted ? "Reopened revision" : "New revision";
  const updated = find(`[data-passage="${p}"][data-change="Updated"]`);
  const before = updated.locator(`[data-learn-difference="${first.current.n}"]`);
  await before.getByText("Before · Revision " + first.current.n, { exact: true }).waitFor();
  await click("[data-learn-changes]");
  check(label + " focuses just the replaced passage", [await find("[data-passage][data-change]").count(),
    await updated.evaluate(el => document.activeElement === el), await find("[data-learn-difference]").count()], [1, true, 1]);
  await before.locator("summary").click();
  const oldText = before.getByText(passage, { exact: true });
  const newText = updated.locator("[data-quote-body]");
  await oldText.waitFor();
  check(label + " compares the complete prior text and citation with the new passage", [
    await oldText.innerText(), await before.getByText(code, { exact: true }).isVisible(), await newText.innerText(),
    await find("[data-learn-cause]").innerText(),
  ], [passage, true, revised, second.questions[1].text]);
  await updated.evaluate(el => el.scrollIntoView({ block: "center" }));
  await focusedShot(restarted ? "difference-reopened" : "difference", label + " with the full previous passage and its citation",
    before, newText, find("[data-learn-changes]"));
  await before.locator("summary").click();
}

async function learn() {
  at("Learn from a selection and ask a suggested question");
  await selectInSummary(page, selection);
  await wait("[data-dive-pill]");
  check("The selection menu clears the title, summary and both saved Learn links", await find("[data-dive-pill]").evaluate((pill) => {
    const area = pill.getBoundingClientRect();
    const covered = (box) => box.top < area.bottom && box.bottom > area.top && box.left < area.right && box.right > area.left;
    const links = [...document.querySelectorAll("[data-learn-source]")];
    const range = document.createRange();
    for (const element of [...links, ...document.querySelectorAll("h1, [data-item-summary]")]) {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        range.selectNodeContents(n);
        if ([...range.getClientRects()].some(covered)) return n.textContent;
      }
      if ([...element.querySelectorAll("svg")].some((el) => covered(el.getBoundingClientRect()))) return "icon";
    }
    return links.length;
  }), 2);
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
    passages: [
      { heading: "The upper bound", text: passage, citations: [citation] },
      { heading: "The lower bound", text: lower, citations: [] },
    ],
  });
  const doc = async () => (await review.view()).learning.find((d) => d.n === n);
  const first = await doc();
  check("Learn records the exact selection and comparison", [first.source.about.quote, first.source.origin.exact, first.source.origin.base, first.source.origin.tip],
    [selection, true, review.base, review.tip]);
  const p = first.current.document.passages[0].id;
  check("The citation matches line one of the reviewed file", first.current.document.passages[0].citations,
    [{ ...citation, lines: { from: 1, to: 1 }, revision: review.tip }]);
  await find("[data-learn-citation]").getByText(code, { exact: true }).waitFor();
  const dialog = find("[data-learn-dialog]");
  await answerEvidence("First explanation", dialog, first.questions[0].read);
  await shot("explanation", "First explanation with a verified code citation");

  at("Drag across two passages and add independent comments to a free question");
  const other = first.current.document.passages[1].id;
  const quote = "Longer intervals are rejected.";
  const quotes = [{ passage: p, quote, comment: revisionNote }, { passage: other, quote: lower, comment: lowerNote }];
  // A single drag crosses the citation and the next heading. Neither belongs in the quoted text.
  await dialog.locator("[data-quote-body] p").evaluateAll(([a, b], quote) => {
    const start = a.firstChild, end = b.firstChild;
    getSelection().setBaseAndExtent(start, start.data.indexOf(quote), end, end.length);
  }, quote);
  await click("[data-quote-selection]");
  // Learn moves focus on the next frame. Let it finish before filling a second field.
  await wait(`[data-learn-quote="${p}"] textarea:focus`);
  for (const q of quotes) await find(`[data-learn-quote="${q.passage}"] textarea`).fill(q.comment);
  check("Selection excludes citation and headings", await find("[data-learn-quote] blockquote").allTextContents(), [quote, lower]);
  await find("[data-learn-words]").fill(free);
  await shot("follow-up", "One question with separate comments on two quoted passages");
  await ask();
  await delivery("Cited revision", [free, revisionNote, quote, p, code, lower, other, lowerNote], {
    edits: [{ op: "replace", passage: p, with: { text: revised, citations: [citation] } }],
  });
  await find('[data-passage][data-change="Updated"]').getByText(revised, { exact: true }).waitFor();
  const second = await doc();
  check("Revision records each quote and comment on the original version",
    [second.current.parent, second.current.replaced, second.questions[1].on, second.questions[1].quotes],
    [first.current.n, [p], first.current.n, quotes]);
  check("The untouched passage and verified citation survive the edit", [
    second.current.document.passages[1], second.current.document.passages[0].citations,
    await find("[data-learn-quote]").count(), await find("[data-learn-words]").inputValue(),
  ], [first.current.document.passages[1], first.current.document.passages[0].citations, 0, ""]);
  await answerEvidence("Revised explanation", dialog, second.questions[1].read);
  await showDifference(first, second, false);

  at("Restart the service and reopen the comparison without a cached prior revision");
  await page.keyboard.press("Escape");
  await hidden("[data-learn-dialog]");
  await page.goto("about:blank");
  await server.close();
  // Retain the bridge's complete delivery history across the SQLite restart.
  server = await start(home, server.bridge);
  ui = uiClient(server);
  review = attach(server, home, repo, review);
  await page.goto(server.url);
  await openItem();
  await click("[data-learn-library]");
  const [read] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "GET" && r.url().endsWith("/learn/" + n)),
    click(`[data-learn-open="${n}"]`),
  ]);
  const { data } = await read.json();
  check("Only the document read supplies its persisted parent after restart",
    [(await doc()).previous ?? null, data.previous, data.current], [null, first.current, second.current]);
  await showDifference(first, second, true);
  await noDelivery("Comparing saved revisions after restart starts no new session");
  await click(`[data-quote-passage="${p}"]`);
  await find("[data-learn-quote] textarea").fill(draftComment);
  await find("[data-learn-words]").fill(draft);
  await mutate(endpoint, () => click("[data-learn-undo]"));
  await find("[data-passage]").getByText(passage, { exact: true }).waitFor();
  await wait("[data-learn-earlier]");
  check("Undo protects the draft from mixing passages from different revisions",
    [await find("[data-quote-passage]").count(), await find("[data-learn-earlier] button").innerText()],
    [0, "Restore revision " + second.current.n]);
  await shot("revision", "After undo, an unsent quote still identifies the newer revision it came from");
  await page.keyboard.press("Escape");
  await hidden("[data-learn-dialog]");
  at("Reload and reopen the saved explanation from the library");
  await page.reload();
  // Electron restores the erased UI hash after reload. Reproduce that navigation in Chromium.
  await page.goto(server.url);
  await openItem();
  await wait('[data-verdict-bar] [aria-label="Unpark"][aria-pressed=true]');
  await wait("[data-guide-revisit]");
  check("The guide gives the reason without revealing the text of either note", [
    await find("[data-row-reminder]").innerText(), (await find("[data-guide-revisit]").innerText()).includes("2 notes"),
    (await find("[data-guide-progress]").innerText()).includes(codeNote),
  ], ["Ask someone", true, false]);
  await click("[data-activity-open]");
  await click('[data-progress-tab="status"]');
  const parked = find("[data-revisit-item]").filter({ hasText: note });
  await parked.waitFor();
  check("Review status keeps the item parked with its personal note", await parked.getByText(/Parked\s*2 private notes/).isVisible(), true);
  check("A private question stays attached after reopening the review", await parked.locator("[data-status-reminder]").innerText(), "Ask someone · " + reminder);
  check("Both original notes retain their own source, text and revision", await parked.locator("[data-status-note]").evaluateAll(nodes =>
    nodes.map(n => [n.querySelector("blockquote")?.innerText, n.querySelector("p.whitespace-pre-wrap")?.innerText, n.querySelector("code")?.innerText])),
    [[selection, note, review.tip.slice(0, 8)], [code, codeNote, review.tip.slice(0, 8)]]);
  await shot("parked", "The parked item, selected passage and saved reminder after reload");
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
  await noDelivery("Visiting the private notebook, the selection and code starts no session");
  await click("[data-activity-open]");
  await click('[data-progress-tab="status"]');
  await parked.locator("[data-revisit-open]").click();
  await hidden("[data-review-status]");
  await click("[data-learn-library]");
  const search = find("[data-learn-search]");
  const result = find(`[data-learn-open="${n}"]`);
  for (const query of [draft, draftComment, lowerNote, code, free]) {
    await search.fill("no-such-explanation");
    await result.waitFor({ state: "hidden" });
    await search.fill(query);
    await result.waitFor();
    check("Library finds the draft by “" + query + "”", await result.locator("[data-learn-status]").innerText(), "Draft");
  }
  await click(`[data-learn-open="${n}"]`);
  await find("[data-passage]").getByText(passage, { exact: true }).waitFor();
  const reopened = await doc();
  check("Undo survives reload with both revisions", [reopened.current.n, reopened.revisions.map((r) => r.n)], [first.current.n, [first.current.n, second.current.n]]);
  const checkDraft = async (label) => check(label, [
    await find("[data-learn-words]").inputValue(), await find("[data-learn-quote]").getAttribute("data-learn-quote"),
    await find("[data-learn-quote] blockquote").textContent(), await find("[data-learn-quote] textarea").inputValue(),
  ], [draft, p, revised, draftComment]);
  await wait("[data-learn-earlier]");
  await checkDraft("Reload recovers the question, exact quote and unsent comment");
  await click("[data-learn-history]");
  await wait(`[data-learn-restore="${second.current.n}"]`);
  await dialog.locator("summary").filter({ hasText: "Quoted passages" }).click();
  check("History shows both quote and comment pairs alongside the revision evidence",
    [await dialog.locator("details blockquote").allInnerTexts(), await dialog.locator("details p").allInnerTexts(),
      await dialog.locator("[data-answer-on]").evaluateAll(nodes => nodes.map(node => node.dataset.answerOn))],
    [[quote, lower], [revisionNote, lowerNote], [review.tip, review.tip]]);
  await shot("history", "Both quoted passages and their comments in the saved revision history");
  await mutate(endpoint, () => click(`[data-learn-restore="${second.current.n}"]`));
  await find("[data-passage]").getByText(revised, { exact: true }).waitFor();
  await hidden("[data-learn-earlier]");
  await checkDraft("History restore keeps the unsent draft on the revised passage");
  await mutate(endpoint, () => click("[data-learn-undo]"));
  await mutate(endpoint, () => click("[data-learn-earlier] button"));
  await wait(`[data-quote-passage="${p}"]`);
  const restored = await doc();
  check("Draft restore returns to the same revision without rewriting history or sending a question",
    [restored.current, restored.revisions, restored.questions], [second.current, second.revisions, second.questions]);
  await noDelivery("Drafting, searching, undo and both restore actions send nothing");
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
  if (route==="change") await click(scope + ' [data-comment-access="change"]');
  const controls = find(scope + " [data-private-comment]");
  await controls.evaluate((el) => el.scrollIntoView({ block: "center" }));
  check("Composer intent for “" + text + "”", [await controls.getAttribute("data-private-comment"), await controls.getAttribute("data-route")],
    [readOnly ? "read-only" : route==="change"?"change":"auto", route]);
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
  if (diff) await selectCode();
  else await selectInSummary(page, quote);
  await click("[data-pill-comment]");
  check(label + " quotes the selection", await find("[data-chain-box] [data-chain-quote]").innerText(), quote);
  const n = await comment("[data-chain-box]", question, "investigate", {
    screenshot: diff ? ["code-question", "Read-only question on the added line in the diff"] : undefined,
  });
  await hidden("[data-chain-box]");
  if (!diff) {
    const ask = (await details(n)).entries[0];
    await linkReminder("waiting", n, ask);
    await find("[data-parked-reminder]").getByText(question, { exact: false }).waitFor();
    check("The linked question is still waiting before FakeRuntime answers",
      [await find("[data-reminder-link]").innerText(), (await details(n)).entries.map(e => e.kind)], ["Open message", ["ask"]]);
  }
  await delivery(label, [question, "> " + quote, file], answer);
  if (diff) await click("[data-viewer-close]");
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
  await click("[data-activity-open]");
  await click("[data-all-comments]");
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

async function clarificationApproval() {
  at("Distinguish a complete private answer from a decision on the same read-only route");
  const vague = "This looks wrong";
  const answer = "The inclusive comparison permits exactly five minutes.";
  const normal = await comment(foot, vague, "clarify");
  await delivery("Complete answer", [vague, "[answered]"], answer + "\n[answered]");
  const ordinary = find(card(normal));
  await ordinary.getByText("Answered privately", { exact: true }).waitFor();
  const settled = await details(normal);
  check("An answered ambiguous comment needs no decision", [
    settled.entries.at(-1).text, settled.ask.clarifying, settled.ask.clarification ?? null,
    await ordinary.locator("[data-clarification-reply], [data-clarification-dismiss]").count(),
    await find(`[data-entry-chain="${normal}"] [data-reply-impact]`).innerText(),
  ], [answer, [1], null, 0, "No code changes"]);
  privateConversations.push(vague, answer);

  const mixed = "Change the limit to 90 seconds. What happens to slower vehicles?";
  const question = "Should I change the limit or explain the effect on slower vehicles?";
  const n = await comment(foot, mixed, "clarify");
  const run = await delivery("Decision required", [mixed, "[needs decision]"], question + "\n[needs decision]");
  const status = find(card(n));
  const clarification = find(`[data-chain-seq="${n}-2"]`);
  const reply = status.locator('[data-clarification-reply="2"]');
  await reply.waitFor();
  await dismissNotice();
  const chain = await details(n);
  check("A delivered clarification still needs the reviewer, with no edit pending", [
    chain.ask.status.kind, chain.ask.clarification, chain.ask.answers[2], chain.entries.map(e => e.text), await pending(),
    await status.locator("[data-message-outcome]").innerText(), await clarification.locator("[data-reply-impact]").innerText(),
    await clarification.locator("[data-answer-to]").getAttribute("data-answer-to"), await status.locator("[data-chain-approve]").count(),
  ], ["answered", { question: 1, reply: 2 }, [1], [mixed, question], [], "Needs your reply", "Read-only · No change requested", "1", 0]);
  await questionEvidence("Clarification", clarification, chain.ask.sources[2]);
  check("The reply heading distinguishes a complete answer from a pending clarification", [
    await find(`[data-chain-seq="${normal}-2"] [data-chain-head] span`).first().innerText(),
    await clarification.locator("[data-chain-head] span").first().innerText(),
  ], ["Read-only answer", "Clarification"]);
  await clarification.locator("[data-question-back]").press("Enter");
  check("The clarification header focuses the original words without echoing them into its bubble", [
    await find("[data-chain-seq]:focus").getAttribute("data-chain-seq"),
    (await clarification.innerText()).includes(mixed),
    (await clarification.locator("[data-question-back]").getAttribute("aria-label")).includes(mixed),
  ], [n + "-1", false, true]);
  await clarification.evaluate(el => el.scrollIntoView({ block: "center" }));
  await focusedShot("decision", "Only the unanswered decision offers Reply and Dismiss", clarification, reply, status.locator("[data-clarification-dismiss]"));

  const original = page.viewportSize();
  await page.setViewportSize({ width: 1100, height: 720 });
  await clarification.evaluate(el => el.scrollIntoView({ block: "center" }));
  check("The focused question keeps a tight outline and a short question fits on one line", await find(`[data-chain-seq="${normal}-1"]`).evaluate(el => {
    const words = el.querySelector("[data-chain-text]");
    const text = document.createRange();
    text.selectNodeContents(words);
    const target = document.querySelector("[data-chain-seq]:focus");
    return [text.getClientRects().length, target?.offsetWidth < target?.parentElement?.offsetWidth, el.offsetWidth < el.parentElement.offsetWidth];
  }), [1, true, true]);
  await focusedShot("narrow-decision", "Jump back to a precise question at the narrow window size", clarification, reply);
  await page.setViewportSize(original);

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
  const before = await review.details();
  const response = await fetch(server.origin + "/v1/ui/reviews/" + review.id + "/actions", {
    method: "POST", headers: { authorization: "Bearer " + server.uiToken, "content-type": "application/json" },
    body: JSON.stringify({ kind: "approve", item, expected: before.decisionToken }),
  });
  const refusal = await response.json();
  check("The current decision token cannot bypass the server's clarification guard",
    [refusal.ok, refusal.error?.code, refusal.error?.message, (await review.details()).approval.state, (await details(n)).ask.clarification],
    [false, "invalid_action", "Reply to the clarification on this item or resolve it before approving.", "none", chain.ask.clarification]);
  await feedback.click();
  await hidden("[data-approval-blocked]");
  const target = find(`[data-comments-to="${n}"]`);
  const quote = target.locator('[data-replying-to="2"]');
  await target.locator("[data-chain-words]:focus").waitFor();
  check("Review feedback targets the original question and exact clarification", [
    await quote.innerText(), await target.locator("[data-chain-words]").inputValue(),
    await target.locator("[data-chain-words]").evaluate((el) => el.getAttribute("aria-describedby").split(" ").includes(el.parentElement.querySelector("blockquote").id)),
  ], ["Reply to clarification · " + question, "", true]);
  await page.keyboard.press("Escape");
  await target.waitFor({ state: "hidden" });
  await reply.click();
  await quote.waitFor();
  await noDelivery("Opening approval, returning to the clarification and choosing Reply send nothing");
  const words = "Keep the current limit. What happens to a 120-second interval?";
  const result = "Two minutes remains within the five-minute limit.";
  await target.locator("[data-chain-words]").fill(words);
  await target.evaluate(el => el.scrollIntoView({ block: "center" }));
  await focusedShot("reply", "The reply composer names the exact decision being answered", quote, target.locator("[data-chain-words]"));
  const sent = await mutate("/conversation", () => target.locator("[data-send-now]").click(), ({operation,...body}) => {
    check("Reply carries an independent operation ID", /^[a-f0-9-]{36}$/.test(operation),true);
    check("Reply submits only the new words to the selected conversation", body, {
      chain: n, access: "auto", text: words, revision: 1, surface: "item", seen: {tip: review.tip, base: review.base},
    });
  });
  await server.service.idle();
  const { started, sent: messages } = server.bridge;
  check("A precise reply reuses the original private session exactly once", [
    sent.chain, sent.route.kind, started.length, messages.length, messages.at(-1)?.thread === run.thread, (await details(n)).ask.clarification ?? null,
  ], [n, "investigate", observations.length, followUps.length + 1, true, null]);
  const prompt = messages.at(-1).message;
  const has = s => prompt.includes(s);
  const summary = {
    requiredTextPresent: [words, "read-only", review.base, review.tip].every(has),
    containsPrivateNote: privateNotes.some(has), containsLearnMaterial: privateLearning.some(has),
    containsUnrelatedConversation: privateConversations.some(has), sensitive: sensitive.test(prompt),
  };
  followUps.push(summary);
  check("The follow-up is read-only and excludes private material", summary, {
    requiredTextPresent: true, containsPrivateNote: false, containsLearnMaterial: false, containsUnrelatedConversation: false, sensitive: false,
  });
  await server.respond(run.thread, result);
  await status.getByText("Answered privately", { exact: true }).waitFor();
  const answered = await details(n);
  check("Reply settles the decision and answers only the new question", [
    answered.entries.map(e => e.text), answered.ask.answers, answered.ask.clarification ?? null, await pending(),
    await status.locator("[data-clarification-reply], [data-clarification-dismiss]").count(), (await details(normal)).entries,
  ], [[mixed, question, words, result], { 2: [1], 4: [3] }, null, [], 0, settled.entries]);
  privateConversations.push(mixed, question, words, result);
  await dismissNotice();
  await mutate("/actions", () => click(approve));
  await wait("[data-verdict-bar] [data-approved]");
  check("Approval now succeeds and resolves both answered conversations", [
    (await review.details()).approval.state, (await details(normal)).state, (await details(n)).state,
  ], ["approved", "approved", "approved"]);
  await mutate("/actions", () => click("[data-verdict-bar] [data-approved]"));
  await wait(approve);
  await noDelivery("Approving and undoing the verdict send no further messages");
}

async function boundaries(diff) {
  at("Clarify mixed intent and override a direct request with Read-only");
  const mixed = "Change the interval to 60 seconds. What happens to battery life?";
  const clarify = "Do you want to change the limit or just investigate the impact on battery life?";
  const forced = "Remove the upper limit entirely.";
  const answer = "That would let every positive interval through. I have made no changes.";
  check("Only the code change is pending", await pending(), [diff.n]);
  let decision;
  for (const [text, response, readOnly] of [[mixed, clarify, false], [forced, answer, true]]) {
    const n = await comment(foot, text, readOnly ? "investigate" : "clarify", {
      readOnly,
      screenshot: readOnly ? ["read-only", "Read-only overrides an explicit edit request"] : ["clarify", "A mixed request asks for clarification before a change"],
    });
    const run = await delivery(readOnly ? "Forced read-only" : "Clarification", [text], readOnly ? response : response + "\n[needs decision]");
    check("Clarification prompt for “" + text + "”", run.message.includes("it isn't clear which"), !readOnly);
    await find(`[data-entry-chain="${n}"]`).getByText(response, { exact: true }).waitFor();
    await dismissNotice();
    const chain = await details(n);
    check("No change queued by “" + text + "”", [chain.entries.map((e) => e.kind), await pending()], [["ask", "reply"], [diff.n]]);
    if (!readOnly) decision = chain;
    check("Only a decision offers clarification actions for “" + text + "”", [
      chain.ask.clarification ?? null, await find(card(n) + " [data-message-outcome]").innerText(),
      await find(card(n) + " [data-clarification-dismiss]").count(),
    ], readOnly ? [null, "Answered privately", 0] : [{ question: 1, reply: 2 }, "Needs your reply", 1]);
    privateConversations.push(text, response);
  }
  const control = find(card(decision.n));
  await control.evaluate(el => el.scrollIntoView({ block: "center" }));
  await shot("clarification", "Two private answers with only the earlier change pending");
  at("Cancel and then deliberately dismiss a separate clarification");
  const dismiss = control.locator("[data-clarification-dismiss]");
  const confirmation = control.locator("[data-clarification-confirmation]");
  await dismiss.click();
  check("Dismiss previews the exact unanswered decision", await confirmation.locator("blockquote").innerText(), clarify);
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await dismiss.waitFor();
  check("Cancel leaves the clarification outstanding", (await details(decision.n)).ask.clarification, decision.ask.clarification);
  await dismiss.click();
  await confirmation.evaluate(el => el.scrollIntoView({ block: "center" }));
  await focusedShot("dismiss", "Resolving without a reply requires confirmation", confirmation, confirmation.locator("[data-clarification-confirm]"));
  await mutate("/actions", () => confirmation.locator("[data-clarification-confirm]").click(), body =>
    check("Confirmation resolves only this conversation", body, { kind: "approve_chain", chain: decision.n, expected: decision.expected }));
  await control.getByText("Resolved", { exact: true }).waitFor();
  const resolved = await details(decision.n);
  check("Dismissal adds no reply and preserves the unrelated pending change", [
    resolved.state, resolved.ask.clarification ?? null, resolved.entries, await dismiss.count(), await pending(),
  ], ["approved", null, decision.entries, 0, [diff.n]]);
  await noDelivery("Neither cancelling nor confirming dismissal contacts an agent");
}

async function promotion() {
  at("Preview and explicitly promote only the edited text of a saved note");
  await click("[data-item-note]");
  const field = find("[data-private-note] textarea");
  const original = await field.inputValue();
  const source = await find("[data-note-source]").innerText();
  check("The saved words survive reload separately from their source", original, note);
  check("The personal note points at the exact selection and revision", [selection, review.tip.slice(0, 8)].every(s => source.includes(s)), true);
  await click("[data-note-picker]");
  await wait('[data-note-index="1"]');
  check("The picker retains both notes after reload", await find("[data-note-index]").allInnerTexts(), [note, codeNote]);
  await click('[data-note-index="1"]');
  const codeSource = await find("[data-note-source]").innerText();
  check("Picking the code note switches the source and text together",
    [await field.inputValue(), [file, code, "line 1", review.tip.slice(0, 8)].every(s => codeSource.includes(s))], [codeNote, true]);
  await click("[data-promote-note]");
  check("Preview contains only the picked code note and its own source",
    [await find("[data-feedback-text]").inputValue(), await find("[data-feedback-source]").innerText()], [codeNote, codeSource]);
  await page.keyboard.press("Escape");
  await hidden("[data-feedback-preview]");
  await click("[data-note-picker]");
  await click('[data-note-index="0"]');
  await click("[data-promote-note]");
  check("The preview starts with the saved note", await find("[data-feedback-text]").inputValue(), original);
  check("Feedback previews the selection and revision separately", await find("[data-feedback-source]").innerText(), source);
  const promoted = "Which intervals are still valid on slow connections?";
  await find("[data-feedback-text]").fill(promoted);
  await noDelivery("Previewing and editing promotion sends nothing");
  await shot("promotion", "Edited feedback before the reviewer chooses Ask read-only");
  const result = await mutate("/conversation", () => click("[data-promote-confirm]"), body => {
    check("The promotion sends only the edited message and the selected summary source", body, {
      access: "read-only", text: promoted, seen: { tip: review.tip, base: review.base },
      about: { kind: "section", item, section: "summary", quote: selection },
    });
  });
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
  await checkNotes("Promoting edited feedback preserves both original notes and sources");
  return promoted;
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

async function rounds(text, diff, promoted) {
  at("Guard the pending batch and send only the original request");
  const request = (await details(diff.n)).entries.find(e => e.kind === "request");
  const pinned = await linkReminder("feedback", diff.n, request);
  await find("[data-parked-reminder]").getByText("Send the pending request", { exact: false }).waitFor();
  check("A private answer does not satisfy a linked change request", await find("[data-reminder-link]").innerText(), "Open message");
  const reply = card(diff.n);
  const words = find(reply + " [data-chain-words]");
  await words.fill(later);
  await click(reply + ' [data-comment-access="change"]');
  await wait(reply + " [data-add-pending]");
  await words.evaluate((el) => el.scrollIntoView({ block: "center" }));
  check("Send now is available independently of the pending batch", await find(reply + " [data-send-now]").isEnabled(), true);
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
    [text.question, text.answer, diff.question, diff.answer, promoted, later].some(s => routing.message.includes(s)), false);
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
  check("The pending preview matches the private messages the writer can read",
    sharedWords, agentView.rounds.chains[0].entries.slice(0, -1).map(e => e.text));
  check("The writer cannot read later requests or unrelated private content",
    [later, ...privateNotes, ...privateLearning, ...privateConversations, text.question, text.answer, promoted].some((s) => context.includes(s)), false);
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
  const result = await server.service.reply(review.id, { thread: writer.thread, chain: n, text }, server.bridge.grant(writer.thread));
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
  check("A later pending request prevents a blanket fix decision", await author.locator("[data-preview-fix]").count(), 0);
  check("Returning to View patch leaves the action unobstructed", await changed.locator("[data-file-history]").evaluate(button => {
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
  const n = await comment(foot, question, "investigate");
  const answer = "The updated maximum is four minutes.";
  const run = await delivery("Partial context", [question], answer, tip);
  const chain = await details(n);
  const reply = chain.entries.at(-1);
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
  await startExplanation("", generalAnswer);
  await startExplanation(custom, customAnswer);
  await learn();
  await clarificationApproval();
  const text = await citedQuestion(false);
  const diff = await citedQuestion(true);
  await messages(text, diff);
  await boundaries(diff);
  const promoted = await promotion();
  const sent = await rounds(text, diff, promoted);
  const latest = await inspectFix(sent);
  await newNotePicker(latest);
  await partialAnswer(diff);
  await learnWholeItem();
  check("No note in outbound messages or Learn material outside Learn",
    observations.filter((r) => r.containsPrivateNote || (r.containsLearnMaterial && !["Initial explanation", "Cited revision", "Custom question"].includes(r.purpose))), []);
  check("Unrelated conversations stay out of every new session", observations.filter(r => r.containsUnrelatedConversation), []);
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
