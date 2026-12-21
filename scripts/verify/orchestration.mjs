import { scriptPlanner } from "../lib/scriptPlanner.mjs";
/** Rehearse the failure between a writer's commit and its reply. Only the provider is simulated.
 * Uses the real private service, SQLite file, Git checkout, IPC actions and built renderer. */
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { commit, git, initRepo, removeQuietly, tempDir, write } from "../lib/harness.mjs";
import { diagnostics, privateFixture } from "../lib/privateFixture.mjs";

const temp = tempDir("verify-writers-");
const repo = initRepo(join(temp, "telemetry"));
const controls = [];
const pending = new Map();
const ok = data => ({ ok: true, data });
const failed = message => ({ ok: false, error: { code: "invalid_action", message } });
const status = thread => fixture.bridge.statuses.get(thread)?.status;
const time = () => new Date().toISOString();

function configure(bridge) {
  const activity = bridge.activity.bind(bridge);
  bridge.activity = async thread => {
    const read = await activity(thread);
    if (!read.ok) return read;
    const request = pending.get(thread);
    const run = status(thread).latestRunId;
    return ok({
      ...read.data,
      session: {
        ...read.data.session,
        requests: request ? [request] : [],
        events: [{ id: "event-1", kind: "plan", status: "completed", at: time(), run }],
      },
      messages: [{ role: "assistant", text: request ? "The two requests describe the same reporting interval. I'll handle them together." : "Checked the interval used by the vehicle." }],
      error: null,
    });
  };
  const control = bridge.control.bind(bridge);
  bridge.control = async (thread, command) => {
    const { action, request, run } = command;
    if (action === "interrupt") {
      if (!run || run !== status(thread)?.activeRunId) return failed("That run has ended.");
      controls.push(command);
      return control(thread, command);
    }
    if (pending.get(thread)?.id !== request) return failed("This request is no longer open.");
    pending.delete(thread);
    bridge.request(thread, 0);
    controls.push(command);
    return ok({ action, request, status: "recorded" });
  };
}
let fixture = await privateFixture(join(temp, "review"), configure);
const { bridge } = fixture;
const plans = scriptPlanner(bridge);
const writerCount = () => bridge.started.length - plans.size;
const browser = await chromium.launch();
const page = await browser.newPage({ colorScheme: "light", reducedMotion: "reduce", viewport: { width: 1440, height: 920 } });
page.setDefaultTimeout(9000);
const { find, check, click, wait, shot, report, errors } = diagnostics(page, process.argv[2], "orchestration");
const current = () => bridge.started.at(-1).thread;
const runCLI = promisify(execFile);
async function invokeWriter(thread, ...args) {
  const result = await runCLI(process.execPath, [resolve("dist/cli/main.js"), args[0], "--json", ...args.slice(1).map(String)], {
    env: { ...process.env, REVIEW_HOME: join(temp, "review"), T3CODE_THREAD_ID: thread, REVIEW_MANAGED: "1", REVIEW_WRITER_TOKEN: "fake-" + bridge.grant(thread)?.run },
    cwd: repo, timeout: 10000,
  }).catch(error => error);
  if (!result.stdout) throw Error("No response from review " + args[0] + ": " + result.stderr);
  return JSON.parse(result.stdout);
}
const head = () => git(repo, "rev-parse", "HEAD");
const interval = n => "export const interval = " + n + ";";
const file = "interval.ts";
const save = (n) => write(repo, file, interval(n) + "\n");
const limit = "limit.ts";
let id;
const base = () => "/v1/ui/reviews/" + id;
const view = () => fixture.ui.view(id);
const call = (path, body) => fixture.ui.call("POST", base() + "/" + path, body);
const act = action => fixture.ui.act(id, action);
const assignments = async () => (await view()).coordination.assignments;
const request = async (item, text) => (await call("conversation", { about: { kind: "item", item }, text, access: "change" })).chain;
const send = async () => {
  await act({ kind: "send_round", operation:crypto.randomUUID(), batchToken: (await view()).batchToken });
  await tick();
};
async function tick() {
  const service = fixture.server.service;
  await service.idle();
  // Two consecutive readings distinguish a brief idle transition from an ended provider run.
  for (let i = 0; i < 2; i++) {
    await service.pollRounds();
    await service.pollAsks();
    await service.idle();
  }
}
async function until(predicate, title) {
  for (let i = 0; i < 45; i++) {
    if (await predicate()) return;
    await new Promise(done => setTimeout(done, 125));
  }
  throw Error(title);
}
const open = async () => {
  await page.goto(fixture.server.url);
  await click('[data-review-card="' + id + '"] [data-card-open]');
  await wait("[data-activity-open]");
};
const activity = async () => {
  await click("[data-activity-open]");
  await page.locator("[data-work-details], [data-review-activity]").first().waitFor();
  if(await find("[data-work-details]").isVisible()) await click("[data-work-details]");
  await wait("[data-review-activity]");
};
const close = async () => {
  await page.keyboard.press("Escape");
  await find("[data-review-status]").waitFor({ state: "hidden" });
};
const assignment = async n => {
  await click('[data-activity-assignment="' + n + '"]');
  await wait('[data-assignment-detail="' + n + '"]');
};
const selectSession = async key => {
  await click('[data-activity-session="' + key + '"]');
  await wait("[data-session-panel]");
};
const ask = async (thread, id, kind, summary, questions = []) => {
  pending.set(thread, { id, kind, at: time(), answerable: true, summary, questions, reason: "Confirm before applying the two requests.", run: status(thread).activeRunId });
  bridge.request(thread, 1);
  await tick();
};
const reply = async (thread, chain, text) => {
  const result = await fixture.server.service.reply(id, { thread, chain, text }, fixture.bridge.grant(thread));
  if (!result.ok) throw Error(JSON.stringify(result.error));
};
const log = [];
const record = async step => {
  const { assignments, leases } = (await view()).coordination;
  log.push({ step, head: head(), writers: leases.length, assignments: assignments.map(a => ({
    id: a.id, state: a.state, attempts: a.attempts.length, hold: a.hold?.kind, problem: a.problem,
    requests: a.requests.map(({ chain, seq, outcome, replySeq, duplicateOf }) => ({ chain, seq, outcome, replySeq, duplicateOf })),
  })) });
  check(step + " · at most one checkout writer", leases.length <= 1, leases.length);
};
const commitFor = (title, ...chains) => commit(repo, title + "\n\n" + chains.map(n => "Review-Comment: " + id + "/" + n).join("\n"));
try {
  save(300);
  write(repo, limit, "export const limit = 900;\n");
  commit(repo, "Existing reports");
  git(repo, "checkout", "-qb", "feature");
  save(120);
  write(repo, limit, "export const limit = 600;\n");
  const initial = commit(repo, "More frequent updates");
  const target = await fixture.create(repo, "Vehicle reporting intervals");
  id = target.id;
  const caption = "Telemetry is sent every two minutes.";
  await fixture.publish(target, [{ n: 1, title: "Reporting", blurb: "Vehicle reporting settings." }], {
    frequency: { chapter: 1, title: "Report more often", summary: caption, files: [file],
      excerpts: [{ caption, file, before: interval(300), after: interval(120) }] },
    limit: { chapter: 1, title: "Cap the longest delay", summary: "The maximum delay falls to ten minutes.", files: [limit],
      excerpts: [{ file: limit, caption: "The limit is in seconds.", before: "export const limit = 900;", after: "export const limit = 600;" }] },
  });
  const item = (await view()).items.find(i => i.id === "frequency");
  await act({ kind: "approve", item: item.id, expected: item.decisionToken });
  const keep = await request("limit", "Keep the constant exported");
  const remove = await request("limit", "Remove the constant");
  const one = await request("frequency", "Report every 60 seconds");
  const duplicate = await request("frequency", "report every 60 seconds.");
  const allowedWriters = [
    { provider: "codex", model: "gpt-6.3-astra", effort: "high" },
    { provider: "claudeAgent", model: "claude-fable-5-2", effort: "max" },
  ];
  check("The orchestrator can use two specific writer configurations", fixture.server.service.setPrefs({ settings: { allowedWriters } }).ok);
  const batch = (await view()).batchToken;
  const answer = bridge.answer.bind(bridge);
  bridge.answer = async (thread, run) => plans.has(thread) && status(thread).latestRunId === run
    ? ok({ kind: "text", text: '{"groups":[],"conflicts":[]}' }) : answer(thread, run);
  await open();
  await click("[data-send-changes]");
  await wait("[data-send-changes]:has-text('Retry')");
  await click("[data-rounds-menu]");
  await wait("[data-planning-error]");
  await wait("[data-batch-writers]:has-text('Codex or Claude')");
  check("Invalid planning leaves the full batch pending, with no writer started",
    plans.size === 3 && writerCount() === 1 && (await view()).rounds.open.length === 4 && !(await assignments()).length);
  await shot("planning-failed", "Planning failed safely and the exact batch can be retried");
  await page.keyboard.press("Escape");
  bridge.answer = answer;
  await click("[data-send-changes]");
  await until(async () => (await assignments()).some(a => a.state === "working"), "Planning retry did not dispatch");
  await tick();
  check("Every Send first plans the exact batch without write access", plans.size === 4 &&
    bridge.started[1]?.agent?.access === "read-only" && JSON.parse(bridge.started[1].message.split("\n").at(-1)).outgoing.length === 4);
  const first = current();
  const groups = await assignments();
  const blocked = groups.find(a => a.hold?.kind === "conflict");
  const running = groups.find(a => a.state === "working");
  check("Independent work starts while two conflicting requests wait", groups.length === 2 && blocked?.requests.length === 2 && running && writerCount() === 2,
    groups.map(a => [a.state, a.hold?.kind, a.problem]));
  check("The active and held assignments keep their separate model and level",
    running.writerModel.model === allowedWriters[1].model && blocked.writerModel.model === allowedWriters[0].model
    && bridge.started.at(-1).agent.provider === "claudeAgent" && bridge.started.at(-1).agent.effort === "max");
  check("Repeated requests use one writer and retain both origins", running.requests.length === 2 &&
    running.requests.find(r => r.chain === duplicate)?.duplicateOf?.chain === one && bridge.started.at(-1).message.includes("It repeats chain " + one));
  check("Held requests remain out of the writer's prompt", !bridge.started.at(-1).message.includes("Remove the constant"));
  let replay;
  try { await act({ kind: "send_round", operation:crypto.randomUUID(), batchToken: batch }); } catch (e) { replay = e.message; }
  check("A stale send is rejected without another writer", replay?.includes("invalid_action") && writerCount() === 2, replay);
  await record("After dispatch");
  await ask(first, "check-install", "command", "npm install");
  await activity();
  await assignment(blocked.id);
  await wait("[data-conflict]");
  await wait("[data-assigned-writer]:has-text('Astra 6.3'):has-text('high')");
  await shot("01", "The conflict is held while an independent correction runs");
  const writer = (await view()).sessions.find(s => s.role === "fix");
  check("Activity names the blocked writer and the requested access", writer?.pending === 1 && writer.agent.access === "ask" && writer.status === "blocked", writer);
  await selectSession(writer.key);
  await wait("[data-session-deny]");
  await shot("02", "A specific command waits for the reviewer in Activity");
  await click("[data-session-deny]");
  await until(() => controls.length === 1, "No denial recorded");
  await tick();
  check("Deny identifies this permission and preserves the checkout", controls[0].action === "deny" && controls[0].request === "check-install" && head() === initial, controls);
  await ask(first, "confirm-interval", "question", "Should this affect uploads too?", [{
    id: "scope", header: "Scope", question: "Which interval should change?", multiple: false, custom: false, required: true,
    options: [{ label: "Reports only", description: "Keep upload timing.", value: "reports" }, { label: "Both", description: "Include uploads.", value: "all" }],
  }]);
  await click('[data-review-status] [aria-label="Refresh review"]');
  await wait("[data-session-answer]");
  await find("[data-session-request]").getByRole("button", { name: /^Reports only/ }).click();
  await shot("03", "The writer asks which interval to update");
  await click("[data-session-answer]");
  await until(() => controls.length === 2, "No answer recorded");
  check("The clarification belongs to this request", controls[1].request === "confirm-interval" && controls[1].answers.scope === "reports", controls[1]);
  await tick();
  save(60);
  const firstSha = commitFor("Report every minute", one, duplicate);
  await record("After commit, before reply");
  await page.goto("about:blank");
  fixture = await fixture.restart();
  await tick();
  const recovered = await view();
  check("Restart retains the busy checkout without resending", recovered.coordination.leases.length === 1 && current() === first && !bridge.sent.length);
  await open();
  await activity();
  await selectSession(writer.key);
  const run = status(first).activeRunId;
  await wait("[data-session-interrupt]");
  await click("[data-session-interrupt]");
  await until(() => controls.length === 3, "No interrupt delivered");
  check("Interrupt refers to precisely the writer run", controls[2].run === run && !status(first).activeRunId, controls[2]);
  await tick();
  await act({ kind: "check" });
  await record("After interrupt");
  const interrupted = (await assignments()).find(a => a.id === running.id);
  check("Committed and unanswered is distinct from unstarted", interrupted.state === "attention" &&
    interrupted.requests.every(r => r.outcome === "committed" && r.replySeq == null), interrupted.problem);
  await click('[data-review-status] [aria-label="Refresh review"]');
  await assignment(running.id);
  await wait("[data-assignment-detail] details:has([data-assignment-acknowledge]) summary");
  await shot("04", "Existing commit with two unanswered requests after restart");
  const inspectionForm=find("[data-assignment-detail] details:has([data-assignment-acknowledge])");
  await inspectionForm.locator("summary").click();
  await inspectionForm.locator("textarea").fill("Checked the commit. I will decide the two requests separately.");
  await click("[data-assignment-acknowledge]");
  await until(async () => (await assignments()).find(a => a.id === running.id).state === "done", "The manual inspection was not recorded");
  await tick();
  await record("After inspection");
  const done = (await assignments()).find(a => a.id === running.id);
  check("Recovery sends no session anything", bridge.sent.length === 0 && writerCount() === 2 && done.attempts.length === 1,
    [bridge.sent.length, writerCount(), done.attempts.length]);
  check("One commit, no invented replies and no duplicate implementation", head() === firstSha &&
    done.requests.every(r=>r.outcome==="acknowledged" && !r.recovered && !r.replySeq && r.commits.includes(firstSha)),done.requests);
  const unanswered=(await view()).itemChains.filter(c=>[one,duplicate].includes(c.n));
  check("Each decision remains open and attributed only to its author",unanswered.length===2 &&
    unanswered.every(c=>c.state!=="approved" && c.entries.length===1 && c.parts[0].state==="open"),unanswered);
  const observed=(await fixture.server.service.journal(id)).data.events.filter(e=>e.kind==="commit_observed");
  check("System observations identify the commit without supplying a report",observed.length===2 &&
    observed.every(e=>e.detail.commits.includes(firstSha) && e.detail.report==="missing"),observed);
  const late=await fixture.server.service.reply(id,{thread:first,chain:one,text:"Unrequested late reply."});
  check("A stopped writer cannot replace the observation",!late.ok && late.error.code==="invalid_action");
  check("Both entries identify the actual changed file",done.requests.every(r=>r.commitFiles?.[firstSha]?.includes(file)));
  await assignment(blocked.id);
  await click('[data-conflict] [data-conflict-keep="' + keep + '.1"]');
  await click("[data-resolve-conflict]");
  await until(() => writerCount() === 3, "Resolving the conflict did not resume independent writing");
  const second = current();
  check("Resolving a conflict starts its assigned model", bridge.started.at(-1).agent.model === allowedWriters[0].model &&
    bridge.started.at(-1).agent.effort === "high");
  const prompt = bridge.started.at(-1).message;
  check("Only the selected instruction reaches the next session", second !== first && prompt.includes("The user chose chain " + keep) && !prompt.includes("Remove the constant"));
  const context = await invokeWriter(second, "context", id);
  const assigned = context.data?.rounds?.assignment;
  check("Writer prompt and context both give the exact reply number", assigned === blocked.id &&
    prompt.includes("--assignment " + assigned + " --report") && context.data.next.some(command => command.includes("--assignment " + assigned)), context.error);
  const respond = (n, answer) => invokeWriter(second, "reply", id, keep, "--assignment", n, "--outcome", answer, "--", "The constant remains exported.");
  check("The CLI refuses a fractional assignment", (await respond(assigned + 0.5, "unchanged")).error?.code === "usage");
  check("The CLI refuses unknown outcomes", (await respond(assigned, "maybe")).error?.code === "usage");
  const wrong = await respond(running.id, "unchanged");
  check("A stale assignment number never saves a reply", wrong.error?.code === "invalid_action" &&
    (await assignments()).find(a => a.id === assigned).requests.find(r => r.chain === keep).replySeq == null, wrong.error);
  const correct = await respond(assigned, "unchanged");
  check("Explicit unchanged outcome works without a phrase prefix", correct.ok, correct.error);
  bridge.finish(second);
  await tick();
  await record("After conflict resolution");
  const settled=(await view()).itemChains.find(c=>c.n===remove);
  check("Choosing a conflicting request once settles only the one set aside",settled.state==="approved" && settled.parts.every(p=>p.state==="resolved"));
  const superseded = (await assignments()).flatMap(a => a.requests).find(r => r.chain === remove);
  check("Superseded work remains traceable and unapplied", superseded.outcome === "superseded" && git(repo, "show", "HEAD:" + limit).includes("export const limit = 600;"));
  await close();
  const follow = await request("frequency", "Use a 45 second interval for reports instead");
  await send();
  const third = current();
  check("A second batch has one new writer on the current revision", [first, second].every(w => w !== third) && (await view()).coordination.leases.length === 1 && head() === firstSha);
  save(45);
  const nextSha = commitFor("Tighten report timing", follow);
  const thirdJob = (await assignments()).find(a => a.state === "working");
  const changed = await invokeWriter(third, "reply", id, follow, "--outcome", "changed", "--assignment", thirdJob.id, "--", "The reporting interval is now 45 seconds.");
  check("The CLI associates the commit with its assignment", changed.ok, changed.error);
  await tick();
  check("The writer keeps its lease until the run ends", (await view()).coordination.leases.length === 1);
  bridge.finish(third);
  await tick();
  await act({ kind: "check" });
  await record("After second round");
  const last = await view();
  check("Every assignment is accounted for with no active lease", last.coordination.assignments.every(a => a.state === "done") && !last.coordination.leases.length,
    last.coordination.assignments.map(a => a.state));
  check("The original behaviour requires review again", last.items.find(i => i.id === "frequency").approval.state === "stale");
  await activity();
  await click("[data-open-journal]");
  const row = chain => find('[data-journal-request="' + chain + '.1"]');
  await row(follow).waitFor();
  check("Each submitted request is accounted for, including an unchanged decision and the rejected alternative",
    await page.locator("[data-journal-request]").count() === 5 &&
    await row(keep).locator('[data-request-outcome="unchanged"]').count() === 1 &&
    await row(remove).locator('[data-request-outcome="superseded"]').count() === 1 &&
    await row(remove).locator("[data-journal-commit],[data-journal-reply]").count() === 0);
  check("Only the follow-up has an actual reply",
    await row(one).locator("[data-journal-reply]").count()===0 &&
    (await row(duplicate).innerText()).includes("Repeated request") &&
    (await row(follow).innerText()).includes("The reporting interval is now 45 seconds.") &&
    !(await row(follow).innerText()).includes("Recovered"));
  const sessionKey = job => last.sessions.find(s => s.thread === job.attempts[0].thread)?.key;
  const writerKey = chain => row(chain).locator("[data-journal-writer]").getAttribute("data-journal-writer");
  check("The first commit and the follow-up identify their own writers and exact patches",
    !!sessionKey(done) && !!sessionKey(thirdJob) && sessionKey(done) !== sessionKey(thirdJob) &&
    await writerKey(one) === sessionKey(done) && await writerKey(follow) === sessionKey(thirdJob) &&
    await row(one).locator('[data-journal-commit="' + firstSha + '"]').count() === 1 &&
    await row(follow).locator('[data-journal-commit="' + nextSha + '"]').count() === 1, [sessionKey(done), sessionKey(thirdJob)]);
  await shot("04b", "The requests behind each commit, with writer replies separate from system observations");
  const search = page.locator("[data-journal] input[type=search]");
  await search.fill(firstSha.slice(0, 12));
  check("Searching by commit includes only its two linked requests",
    await page.locator("[data-journal-request]").count() === 2 && await row(one).isVisible() && await row(duplicate).isVisible());
  await search.fill("");
  await row(follow).locator("[data-journal-writer]").click();
  await wait('[data-session-panel="' + thirdJob.attempts[0].thread + '"]');
  check("Opening the writer selects the exact session responsible for that commit",
    await find('[data-activity-session="' + sessionKey(thirdJob) + '"]').getAttribute("aria-pressed") === "true");
  await click("[data-open-journal]");
  await click('[data-journal-group="events"]');
  await wait("[data-journal-event]");
  const newest = await find("[data-journal-event] summary").innerText();
  check("The latest event uses the request subject and its result", newest.includes("45 second interval") && newest.includes("Work complete"), newest);
  await shot("04c", "Detailed activity names the request and writer step behind each event");
  await click('[data-journal-group="files"]');
  await wait("[data-file-effect]");
  const journal = await find("[data-journal]").innerText();
  const references = await page.locator("[data-journal] [data-request-ref]").evaluateAll(nodes => nodes.map(node => node.dataset.requestRef));
  check("Journal has both commits and references to the corresponding requests", journal.includes(firstSha.slice(0, 8)) &&
    journal.includes(nextSha.slice(0, 8)) && [one, duplicate, follow].every(n => references.includes(n + ".1")), { journal: journal.slice(0, 500), references });
  await shot("05", "File effects link both changes to their assignments and each originating conversation");
  await click('[data-journal-group="requests"]');
  await row(duplicate).locator("[data-request-ref]").click();
  await find("[data-review-status]").waitFor({ state: "hidden" });
  await wait('[data-chain-seq="' + duplicate + '-1"]:focus');
  check("The original entry opens without an invented answer",await page.locator('[data-chain-seq="' + duplicate + '-2"]').count()===0);
  await shot("05b","Original request with a missing writer report");
  const decision = '[data-fix-decision="' + duplicate + '"]';
  check("Fixes can be revisited in this review", await page.locator("[data-next-change]").isVisible());
  check("Recovered evidence offers inspection without automatic credit", await page.locator(decision + " [data-preview-fix]").count() === 0);
  const displayed = (await view()).itemChains.find(c => c.n === duplicate);
  const preview = await call("fix-preview", { chain: duplicate });
  check("The server also blocks acceptance", !!preview.blocked && preview.restore.kind === "manual");
  await act({ kind: "approve_chain", chain: duplicate, expected: displayed.expected });
  const accepted = await view();
  check("Explicit resolution applies to the displayed conversation only",
    accepted.itemChains.find(c => c.n === duplicate)?.state === "approved" &&
    accepted.itemChains.find(c => c.n === one)?.state !== "approved");
  check("Other changes keep the item stale", accepted.items.find(i => i.id === "frequency").approval.state === "stale");
  await click("[data-next-change]");
  await wait("[data-chain-seq]:focus");
  check("Next change returns to an outstanding reply in context",
    await find("[data-chain-seq]:focus").getAttribute("data-chain-entry") === "reply" &&
    await find("[data-chain-seq]:focus").getAttribute("data-chain-seq") !== duplicate + "-2");

  await wait("[data-chapter-label]");
  if (await find("[data-chapter-label]").getAttribute("aria-expanded") !== "true") await click("[data-chapter-label]");
  await click('[data-item-row="frequency"]');
  await wait('[data-item-page="frequency"] h1');
  await click("[data-diff-open]");
  await click("[data-changes-since]");
  await wait("[data-history-body]");
  const changes = await call("history", { path: file });
  const cumulative = await find("[data-history-body]").innerText();
  check("The cumulative diff starts at the approved version and ends at the current version",
    cumulative.includes("120") && cumulative.includes("45") && !cumulative.includes("60;") && [firstSha, nextSha].every(sha => JSON.stringify(changes).includes(sha)), cumulative);
  await shot("06", "Approval to current version across both rounds");
  await click('[data-history-commit="' + firstSha + '"]');
  await wait("[data-history-preview]");
  const delta = await find("[data-history-body]").innerText();
  check("A single assignment can be inspected in isolation", delta.includes("120") && delta.includes("60") && !delta.includes("45;"), delta);
  await shot("07", "One fix in isolation");
  await click("[data-history-preview]");
  await wait("[data-revert-reason]");
  const reason = await find("[data-revert-reason]").innerText();
  check("The dependent edit prevents a destructive revert", reason.trim() && !await page.locator("[data-history-revert]").count() &&
    head() === nextSha && git(repo, "rev-list", "--count", initial + "..HEAD") === "2" && git(repo, "status", "--porcelain") === "", reason);
  await shot("08", "The original fix cannot safely be reversed over the later edit");
  const startsBeforeFollowUp = writerCount();
  const sentBeforeFollowUp = bridge.sent.length;
  await click("[data-history-subsequent] > summary");
  const later = await find("[data-history-subsequent]").innerText();
  check("History identifies the later request's edit on this exact file",
    later.includes("Tighten report timing") && await find("[data-history-overlap]").getAttribute("data-history-overlap") === file, later);
  await click('[data-history-follow-up="' + one + '"]');
  const conversation = '[data-chain-card="' + one + '"]';
  await wait(conversation);
  const threadText = await find(conversation).innerText();
  check("A follow-up on a blocked revert opens the original request without sending work",
    threadText.includes("Report every 60 seconds") && !await page.locator("[data-history]").count() &&
      writerCount() === startsBeforeFollowUp && bridge.sent.length === sentBeforeFollowUp && head() === nextSha, threadText);
  await shot("08b", "Further changes can be discussed at the original request without a new assignment");
  // A reply and a clean tree are insufficient proof of a stopped writer. Keep another
  // review of the same checkout queued until this precise attempt is accounted for.
  await page.goto("about:blank");
  const original = id;
  const other = await fixture.create(repo, "Timing across vehicles");
  await fixture.publish(other, [{ n: 1, title: "Maximum delay", blurb: "Bound the reporting delay." }], {
    ceiling: { chapter: 1, title: "Keep the ten-minute limit", summary: "Reduce the maximum delay to 600 seconds.",
      files: [limit], excerpts: [{ file: limit, caption: "The limit is in seconds.", before: "export const limit = 900;", after: "export const limit = 600;" }] },
  });
  const shorter = await request("frequency", "Report every 30 seconds.");
  await send();
  const missing = current();
  const active = (await assignments()).find(a => a.state === "working");
  const started = writerCount();
  id = other.id;
  const queued = await request("ceiling", "Set the maximum delay to 500 seconds.");
  await send();
  check("A second review queues its change on the same checkout", (await assignments())[0]?.state === "queued" && writerCount() === started);
  id = original;
  save(30);
  const missingSha = commitFor("Set the new interval", shorter);
  await reply(missing, shorter, "Changed the interval to 30 seconds.");
  bridge.gone(missing);
  await tick();
  const held = async message => {
    const a = (await assignments()).find(a => a.id === active.id);
    const b = (await fixture.ui.view(other.id)).coordination.assignments[0];
    const leases = (await view()).coordination.leases;
    check(message, a.state === "unknown" && b.state === "queued" && leases.length === 1 && leases[0].state === "unknown"
      && leases[0].holder.id === a.id && writerCount() === started && head() === missingSha, [a.state, b.state, leases.length]);
  };
  await held("A lost writer stays exclusive even after committing and replying");
  await record("After lost writer");
  fixture = await fixture.restart();
  await tick();
  await held("Restart preserves both the missing writer and the queued review");
  await open();
  await activity();
  await assignment(active.id);
  await shot("09", "A clean committed change still waits for the missing writer to be confirmed stopped.");
  const recovery = (await view()).coordination.recovery[active.id];
  const retry = { kind: "retry", assignment: active.id, attempt: recovery.attempt, expected: (await assignments()).find(a => a.id === active.id).expected };
  const refused = async body => {
    try { await call("assignments", body); } catch (e) { return e.message.includes("invalid_action"); }
    return false;
  };
  check("Neither a bare Retry nor confirmation of the wrong attempt frees a writer",
    recovery.retry === "confirm_first" && await refused(retry)
      && await refused({ ...retry, confirmedStopped: true, attempt: recovery.attempt + 1 }));
  await held("Invalid confirmation did not dispatch the second writer");
  await call("assignments", { ...retry, confirmedStopped: true });
  await tick();
  const otherWriter = current();
  check("Only the second review starts after confirmation", writerCount() === started + 1 && otherWriter !== missing
    && (await assignments()).find(a => a.id === active.id).state === "done" && (await fixture.ui.view(other.id)).coordination.assignments[0].state === "working");
  id = other.id;
  write(repo, limit, "export const limit = 500;\n");
  const limitSha = commitFor("Limit the maximum delay", queued);
  await reply(otherWriter, queued, "The limit is now 500 seconds.");
  bridge.finish(otherWriter);
  await tick();
  await record("Second review finishes its independent change");
  check("Both commits remain intact with no repeat and no lease", (await assignments())[0].state === "done" &&
    !(await view()).coordination.leases.length && head() === limitSha && git(repo, "show", "HEAD:" + file).includes(interval(30))
    && git(repo, "rev-list", "--count", nextSha + "..HEAD") === "2" && !git(repo, "status", "--porcelain"));
  check("No renderer exceptions", errors.length === 0, errors);
  report({ log, controls });
} catch (error) {
  await shot("failure", "Failure location").catch(() => {});
  report({ log, controls, failure: error.message });
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  await fixture.server.close();
  removeQuietly(temp);
}
