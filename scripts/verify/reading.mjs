/** Exercise real review state, routing, Git and the built renderer. Only the
 * writer and planner are scripted. All stores and commits are disposable. */
import { join } from "node:path";
import { chromium } from "playwright";
import { commit, git, initRepo, removeQuietly, tempDir, write } from "../lib/harness.mjs";
import { diagnostics, privateFixture } from "../lib/privateFixture.mjs";
import { scriptPlanner } from "../lib/scriptPlanner.mjs";

const temp = tempDir("verify-reading-");
for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];
process.env.GIT_CONFIG_GLOBAL = join(temp, "gitconfig");
process.env.GIT_CONFIG_NOSYSTEM = "1";
const repo = initRepo(join(temp, "app"));
const app = await privateFixture(join(temp, "home"));
scriptPlanner(app.bridge);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1340, height: 780 }, colorScheme: "dark", reducedMotion: "reduce" });
page.setDefaultTimeout(6500);
const { wait, click, find, check, errors, report, shot } = diagnostics(page, process.argv[2], "reading");
const service = app.server.service;
const settle = () => page.evaluate(async () => {
  await document.fonts.ready;
  await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
});
const line = (name, value) => "export const " + name + " = " + value + ";";
const save = (name, value) => write(repo, name + ".ts", line(name, value) + "\n");
const item = (name, title, summary) => ({
  title, summary, chapter: 1, files: [name + ".ts"],
  excerpts: [{ file: name + ".ts", caption: summary, before: line(name, 5), after: line(name, 10) }],
});
const tick = async () => {
  for (let i = 0; i < 3; i++) {
    await service.idle();
    await service.pollRounds();
    await service.pollAsks();
  }
  await service.idle();
};
try {
  const names = ["retention", "interval", "delay"];
  names.forEach(name => save(name, 5));
  commit(repo, "Original reporting settings");
  git(repo, "checkout", "-qb", "feature");
  names.forEach(name => save(name, 10));
  commit(repo, "Extend reporting limits");
  const author = await app.create(repo, "Error reporting");
  const { id } = author;
  const view = () => app.ui.view(id);
  await app.publish(author, [{ n: 1, title: "Offline errors", blurb: "What happens on a slow connection." }], {
    retention: item("retention", "Reports stay on the phone for longer", "Keep ten reports on the phone while offline."),
    interval: item("interval", "Send a report every ten minutes", "Send fewer reports to the server."),
    delay: { ...item("delay", "Allow time to reconnect", "The offline banner appears after ten seconds."),
      why: Array.from({ length: 8 }, (_, i) => "Connection " + (i + 1) + ". A brief switch from Wi-Fi to the mobile network can pause a save. The draft stays on the device until the server confirms it has a copy.").join("\n\n") },
  });
  const draft = '[data-item-page="delay"] [data-comments-new] textarea[data-chain-words]';
  const input = "Will the app keep my draft if I close it?";
  const place = () => page.evaluate(selector => {
    const field = document.querySelector(selector);
    return { text: field.value, focus: field === document.activeElement, start: field.selectionStart, end: field.selectionEnd,
      offset: field.getBoundingClientRect().top - document.querySelector("[data-page-scroll]").getBoundingClientRect().top };
  }, draft);
  const request = async (slug, text) => {
    const composer = '[data-item-page="' + slug + '"] [data-comments-new]';
    await find(composer + " [data-chain-words]").fill(text);
    await click(composer + ' [data-comment-access="change"]');
    const sent = page.waitForResponse(response => response.url().endsWith("/conversation"));
    await click(composer + " [data-send-now]");
    const result = await (await sent).json();
    if (!result.ok) throw Error(JSON.stringify(result.error));
    await tick();
    const { chain } = result.data;
    const job = (await view()).coordination.assignments.find(a => a.state === "working" && a.requests.some(r => r.chain === chain));
    if (!job) throw Error("No writer for request " + chain);
    return { thread: job.attempts.at(-1).threadId, chain, assignment: job.id };
  };
  const respond = async (job, outcome, text) => {
    const result = await service.reply(id, { ...job, outcome, text }, app.bridge.grant(job.thread));
    if (!result.ok) throw Error(JSON.stringify(result.error));
    app.bridge.finish(job.thread);
    await tick();
    await app.ui.act(id, { kind: "check" });
  };
  await page.goto(app.server.url);
  await click('[data-review-card="' + id + '"] [data-card-open]');
  await page.getByText("Start reviewing", { exact: true }).click();
  const fix = await request("retention", "Keep only two reports on the phone.");
  await wait('[data-reading-indicator="working"]');
  await click("[data-next]");
  await wait('[data-verdict-item="interval"]');
  save("retention", 2);
  commit(repo, "Reduce the limit\n\nReview-Comment: " + id + "/" + fix.chain);
  await respond(fix, "changed", "The phone now keeps only two reports.");
  await wait('[data-reading-indicator="change"]');
  const question = await request("interval", "Wait for a connection before reporting.");
  await click("[data-next]");
  await wait('[data-verdict-item="delay"]');
  await find(draft).fill(input);
  await find(draft).evaluate(el => el.setSelectionRange(5, 12));
  await settle();
  const before = await place();
  await respond(question, "question", "Should a mobile connection count?");
  await wait('[data-reading-indicator="question"]');
  await settle();
  const arrived = await place();
  check("Returning writers do not move the reader or the caret", before.focus && arrived.focus &&
    arrived.start === 5 && arrived.end === 12 && Math.abs(arrived.offset - before.offset) < 3, { before, arrived });
  await shot("01", "Two updates arrive during an unfinished comment");
  const starts = app.bridge.started.length;
  const sends = app.bridge.sent.length;
  const unread = () => page.evaluate(() => Number(document.querySelector("[data-activity-unread]")?.textContent ?? 0));
  const initialUnread = await unread();
  const reply = job => '[data-chain-seq="' + job.chain + '-2"]';
  await click("[data-next-change]");
  await wait(reply(question) + ":focus");
  await wait("[data-next-update]");
  check("The question comes first with no competing item approval", !await page.locator("[data-verdict-bar]").count());
  check("Answer is available without an unrelated empty composer", await find('[data-writer-answer="2"]').isVisible()
    && !await find("[data-comments-new]").isVisible());
  await settle();
  check("Visiting reads just the question", initialUnread >= 2 && await unread() === initialUnread - 1, initialUnread);
  await shot("02", "The question and original request in the document");
  await click("[data-next-update]");
  await wait(reply(fix) + ":focus");
  await click("[data-preview-fix]");
  await wait("[data-accept-fix]");
  await wait('[data-change-evidence] [data-changed="After"]');
  const patch = await find("[data-change-evidence]").innerText();
  check("The Git patch shows both values and another open request still blocks approval",
    patch.includes("retention = 10") && patch.includes("retention = 2") && await find("[data-accept-fix]").isDisabled(), patch);
  await shot("03", "Verified fix evidence before a decision");
  await click("[data-return-reading]");
  await wait(draft);
  await settle();
  const after = await place();
  check("One Return restores the unfinished comment, selection and reading position", after.focus &&
    after.text === input && after.start === 5 && after.end === 12 && Math.abs(after.offset - before.offset) < 3, { before, after });

  await click("[data-chapter-layout]");
  await click('[data-chapter-mode="flow"]');
  await wait('[data-chapter-active="true"][data-chapter-item="delay"]');
  await click('[data-sidebar="trigger"]');
  await wait("[data-collapsed-update]");
  await find(draft).focus();
  await find(draft).evaluate(el => { el.scrollIntoView({ block: "center" }); el.setSelectionRange(1, 4); });
  await settle();
  const flow = await place();
  await click("[data-collapsed-update]");
  await wait(reply(question) + ":focus");
  await wait("[data-next-update]");
  await click("[data-return-reading]");
  await wait('[data-chapter-item="delay"]');
  await wait(draft + ":focus");
  await settle();
  const restored = await place();
  check("Continuous reading returns to the same draft with the outline closed",
    flow.focus && restored.focus && restored.start === 1 && restored.end === 4 && restored.text === input &&
    Math.abs(flow.offset - restored.offset) < 3, { flow, restored });
  await click('[data-topbar] [data-sidebar="trigger"]');
  await wait('[data-sidebar-state="expanded"]');
  await click("[data-chapter-layout]");
  await click('[data-chapter-mode="single"]');
  await wait('[data-verdict-item="delay"]');
  await click("[data-next]");
  await wait('[data-checkpoint-update="question"]');
  await shot("04", "Checkpoint with both decisions still open");
  await click("[data-checkpoint-update]");
  await wait(reply(question) + ":focus");
  await page.keyboard.press("Alt+ArrowLeft");
  await wait('[data-checkpoint-update="question"]');
  await click("[data-notifications]");
  await click('[data-notification="question"] [data-notification-open]');
  await wait(reply(question) + ":focus");
  check("An Activity row opens one reply without starting a walk", !await page.locator("[data-next-update]").count());
  await click("[data-return-reading]");
  await wait('[data-checkpoint-update="question"]');
  const review = await view();
  check("Looking, skipping and returning leave decisions and provider activity alone",
    review.items.every(item => item.approval.state !== "approved") && review.itemChains.every(c => c.state === "waiting") &&
    app.bridge.started.length === starts && app.bridge.sent.length === sends && !review.coordination.leases.length);

  await click("[data-checkpoint-update]");
  await wait(reply(question) + ":focus");
  await click('[data-writer-answer="2"]');
  const box = '[data-comments-to="' + question.chain + '"]';
  const answer = "Yes, mobile counts. Keep the reporting interval as it is.";
  await wait(box + " textarea:focus");
  await find(box + " textarea").fill(answer);
  const submit = box + " [data-send-now]";
  check("The answer names its recipient and has not been sent", await find(submit).innerText() === "Send answer"
    && app.bridge.started.length === starts && app.bridge.sent.length === sends);
  await shot("05", "Answer goes to the writer only on explicit send");
  const submitted = page.waitForResponse(response => response.url().endsWith("/conversation"));
  await click(submit);
  const result = await (await submitted).json();
  if (!result.ok) throw Error(JSON.stringify(result.error));
  await tick();
  const sent = await view();
  const assignments = sent.coordination.assignments.filter(a => a.state === "working");
  const replies = sent.itemChains.find(c => c.n === question.chain).entries.filter(e => e.text === answer);
  check("Sending targets just the question and leaves the fix pending", replies.length === 1 &&
    assignments.length === 1 && assignments[0].requests.length === 1 && assignments[0].requests[0].chain === question.chain &&
    sent.itemChains.find(c => c.n === fix.chain).state === "waiting", assignments);
  await respond({ chain: question.chain, assignment: assignments[0].id, thread: assignments[0].attempts.at(-1).threadId },
    "unchanged", "The interval is unchanged.");
  await wait('[data-chain-seq="' + question.chain + '-4"]');
  const choices = '[data-choose-request="' + question.chain + '"]';
  await click(choices + ' > summary');
  await page.locator(choices + " [data-part-resolve]").nth(1).waitFor();
  check("Two open requests offer individual decisions", await page.locator(choices + " [data-part-resolve]").count() === 2 &&
    !await page.locator('[data-chain-card="' + question.chain + '"] [data-chain-approve]').count());
  await click(choices + " [data-part-resolve]");
  await click(choices + " [data-part-confirm]");
  await wait('[data-chain-card="' + question.chain + '"] [data-chain-approve]');
  const partial = (await view()).itemChains.find(c => c.n === question.chain);
  check("Resolving one leaves the other request open", partial.state !== "approved" &&
    partial.parts.filter(p => p.state === "open").length === 1);
  await click('[data-chain-card="' + question.chain + '"] [data-chain-approve]');
  await wait("[data-resolved-thread]");
  await click("[data-next-update]");
  await wait(reply(fix) + ":focus");
  await click("[data-preview-fix]");
  await wait("[data-accept-fix]:enabled");
  await wait('[data-change-evidence] [data-changed="After"]');
  await click("[data-accept-fix]");
  await wait("[data-fix-approved]");
  await wait('[data-change-evidence] [data-changed="After"]');
  await settle();
  check("The approval and the changed lines stay in view", await find("[data-fix-approved]").evaluate(el => {
    const pane = el.closest("[data-page-scroll]").getBoundingClientRect();
    const last = el.closest("[data-fix-decision]").querySelector('[data-changed="After"]');
    return el.getBoundingClientRect().top >= pane.top && last.getBoundingClientRect().bottom <= pane.bottom;
  }));
  await shot("06", "The approved change stays in context");
  await click("[data-return-reading]");
  await wait("[data-chapter-checkpoint]");
  const decided = await view();
  check("Explicit decisions close both conversations without approving the items", decided.itemChains.every(c => c.state === "approved")
    && !decided.tally.approved && !await page.locator("[data-checkpoint-update]").count());
  check("No renderer errors", !errors.length, errors);
} catch (error) {
  await shot("error", "Reading failure").catch(() => {});
  throw error;
} finally {
  report();
  await browser.close();
  await app.server.close();
  removeQuietly(temp);
}
