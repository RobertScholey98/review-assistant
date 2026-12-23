/** A rejected provider start, a fresh author and a stale browser. The model is simulated, the server is real. */
import { join } from "node:path";
import { chromium } from "playwright";
import { commit, git, initRepo, removeQuietly, tempDir, write } from "../lib/harness.mjs";
import { diagnostics, privateFixture } from "../lib/privateFixture.mjs";

const dir = tempDir("writer-recovery-");
const starts = [];
let app = await privateFixture(join(dir, "home"), bridge => {
  bridge.models = async () => ({
    problem: null,
    providers: [
      ["codex", "gpt-6.1-terra", ["low", "medium"]],
      ["claudeAgent", "claude-sonnet-5-5", ["low", "high", "xhigh"]],
    ].map(([provider, id, levels]) => ({
      provider, source: "saved", checkedAt: null, problem: null, complete: true,
      models: [{ id, title: id, aliases: [], isDefault: true, legacy: false,
        efforts: levels.map(level => ({ id: level, label: level === "xhigh" ? "Extra High" : level, isDefault: level === "high" })) }],
    })),
  });
  const start = bridge.start.bind(bridge);
  bridge.start = async input => {
    starts.push(input.agent);
    if (input.agent.provider === "codex") return { kind: "failed", error: "Model gpt-6.1-terra is not advertised by provider codex. Choose another." };
    return start(input);
  };
});
const browser = await chromium.launch();
const page = await browser.newPage({ colorScheme: "dark", reducedMotion: "reduce", viewport: { width: 1100, height: 720 } });
page.setDefaultTimeout(8_000);
const { find, check, click, wait, shot, report, errors } = diagnostics(page, process.argv[2], "writer-recovery");
try {
  const path = initRepo(join(dir, "reports"));
  write(path, "interval.ts", "export const interval = 90;\n");
  commit(path, "Initial interval");
  git(path, "checkout", "-qb", "feature");
  write(path, "interval.ts", "export const interval = 60;\n");
  commit(path, "Send reports every minute");
  const old = git(path, "rev-parse", "HEAD");
  const input = { path, base: "main", tip: "feature" };
  const { token } = await app.ui.call("POST", "/v1/ui/plans", input);
  const request = { input, token, choice: { kind: "skip" }, title: "Update reporting intervals", ownership: "peer",
    agent: { provider: "codex", model: "gpt-6.1-terra", effort: "low", access: "ask" } };
  const { review: id } = await app.ui.call("POST", "/v1/ui/plans/create", request);
  await app.server.service.idle();
  const initial = await app.ui.view(id);
  check("A rejected launch needs attention and retains the review", initial.agentSetup.retry.reason.includes("gpt-6.1-terra")
    && initial.attention.some(a => a.id.startsWith("writer/")) && starts.length === 1);
  await page.goto(app.server.url);
  await click('[data-review-card="' + id + '"] [data-card-open]');
  await wait("[data-change-agent]");
  await shot("01", "Unavailable model. The review shows the failure and a route back to settings.");
  await click("[data-change-agent]");
  await wait("[data-review-settings]");
  check("The dialog starts on the rejected model with no option for full access to a peer PR",
    (await find("[data-review-model]").getAttribute("data-review-model")) === request.agent.model && !(await page.locator("[data-review-access]").count()));
  await click("[data-review-writer]");
  await click('[data-review-provider="claudeAgent"]');
  check("Browsing another provider never changes the writer", await find("[data-review-model]").getAttribute("data-review-model") === request.agent.model);
  await click('[data-model-favorite="claude-sonnet-5-5"]');
  await click('[data-review-provider="codex"]');
  await find("[data-model-search]").fill("sonnet");
  await find("[data-model-search]").press("ArrowDown");
  check("Keyboard search finds a Claude model from the Codex list",
    await page.locator('[data-model-option="claude-sonnet-5-5"]:focus').count() === 1);
  await page.keyboard.press("Enter");
  await wait('[data-effort-level="high"]:focus');
  check("Switching providers selects Sonnet at the advertised Claude default", await find("[data-review-model]").getAttribute("data-review-model") === "claude-sonnet-5-5"
    && await find('[data-review-effort="high"]').isVisible());
  check("Reasoning follows the model and shows the provider default separately", await page.locator("[data-effort-level]").count() === 3
    && !(await page.locator('[data-effort-level="medium"]').count()) && (await find('[data-effort-level="high"]').innerText()).includes("Default"));
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await wait('[data-effort-level="xhigh"][aria-checked="true"]');
  check("Choosing Extra High starts no writer", starts.length === 1 && await find('[data-review-effort="xhigh"]').isVisible());
  await page.keyboard.press("Escape");
  await find("[data-model-picker]").waitFor({ state: "hidden" });
  await shot("02", "Switch models before restarting with the same PR and permission prompts.");
  await click("[data-restart-writer]");
  await find("[data-review-settings]").waitFor({ state: "hidden" });
  await app.server.service.idle();
  const next = await app.ui.view(id);
  check("One replacement launch keeps the exact comparison and access", starts.length === 2 && starts[1].model === "claude-sonnet-5-5"
    && starts[1].access === "ask" && starts[1].effort === "xhigh" && next.git.tipSha === initial.git.tipSha
    && next.git.baseSha === initial.git.baseSha && next.agentSetup.blocked && !next.agentSetup.retry);
  const replay = await app.server.service.changeAgent(id, { token: initial.agentSetup.token, agent: request.agent, retry: true });
  check("A delayed submit does not launch a second author", !replay.ok && starts.length === 2);
  const publish = (id, thread) => app.publish({ id, thread }, [{ n: 1, title: "Reporting", blurb: "Timing settings." }], {
    interval: { chapter: 1, title: "Report every minute", summary: "Reduce the wait for a fresh reading from 90 seconds to 60.",
      files: ["interval.ts"], excerpts: [{ file: "interval.ts", before: "export const interval = 90;", after: "export const interval = 60;", caption: "Use a one-minute interval." }] },
  });
  await publish(id, app.bridge.started[0].thread);
  await wait("[data-chapter-label]");
  check("The new writer publishes into the original review and clears the failure", !(await find("[data-review-empty]").isVisible())
    && !(await app.ui.view(id)).attention?.some(a => a.id.startsWith("writer/")));
  await page.goto("about:blank");
  app = await app.restart();
  const restored = await app.ui.view(id);
  check("The new provider, reasoning level and review survive server restart without running again", restored.agent.provider === "claudeAgent" && restored.agent.effort === "xhigh"
    && restored.items.length === 1 && !restored.agentSetup.retry && starts.length === 2 && git(path, "rev-parse", "HEAD") === old);
  await page.goto(app.server.url);
  await click("[data-new-review]");
  await click("[data-recent-checkout]");
  await wait("[data-plan-preview]");
  await wait('[data-plan-access="auto"]');
  check("The recent checkout reopens the same repository", await find("[data-repo-path]").inputValue() === path);
  await click("[data-plan-writer]");
  await click('[data-plan-provider="favorites"]');
  await wait('[data-model-option="claude-sonnet-5-5"]');
  check("The starred model is available in a new review after restart", await page.locator("[data-model-option]").count() === 1);
  await page.keyboard.press("Escape");
  await find("[data-model-picker]").waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  await find("[data-new-review-dialog]").waitFor({ state: "hidden" });
  await click('[data-review-card="' + id + '"] [data-card-open]');
  await wait("[data-chapter-label]");
  await shot("03", "The original review after publishing and restarting the app.");

  // A standalone commit can arrive after the app records a failed start.
  const plan = await app.ui.call("POST", "/v1/ui/plans", input);
  const { review: late } = await app.ui.call("POST", "/v1/ui/plans/create", { ...request, token: plan.token, title: "Late publication" });
  await app.server.service.idle();
  const failures = async () => (await app.ui.reviews()).find(row => row.id === late).threads.failed;
  check("The second launch failed before publication", await failures() === 1);
  const attempts = starts.length;
  await publish(late, null);
  await click("[data-title-home]:visible");
  await click(`[data-review-card="${late}"] [data-card-open]`);
  await wait('[data-phase="start_failed"]');
  check("A published review no longer offers to retry its failed launch", !await page.locator("[data-thread-retry]").count());
  await click("[data-dismiss-writer]");
  await find('[data-phase="start_failed"]').waitFor({ state: "hidden" });
  check("Dismissing clears the Home count without replacing the writer or its items",
    await failures() === 0 && starts.length === attempts && (await app.ui.view(late)).items.length === 1);
  await click("[data-title-home]:visible");
  await click("[data-projects-open]");
  await click(`[data-project-entry="${initial.project.id}"]`);
  await click("[data-edit-project]");
  const access = find("[data-project-writer-access]");
  check("New projects default to Auto for local review writers", await access.getAttribute("data-project-writer-access") === "auto");
  await access.click();
  await page.getByRole("option", { name: "Full access", exact: true }).click();
  await click("[data-project-save]");
  await wait("[data-project-new-review]");
  await click("[data-project-new-review]");
  await wait("[data-plan-preview]");
  await wait('[data-plan-access="write"]');
  await click('[data-plan-ownership="peer"]');
  check("Peer reviews keep Ask first even when this project allows unattended work",
    !(await page.locator("[data-plan-access]").count()) && (await find("[data-writer-controls]").innerText()).includes("Ask first"));
  await click('[data-plan-ownership="mine"]');
  await click('[data-plan-access="write"]');
  await page.getByRole("option", { name: "Ask before commands and edits" }).click();
  await wait('[data-plan-access="ask"]');
  await click("[data-plan-writer]");
  await click('[data-plan-provider="favorites"]');
  await click('[data-model-option="claude-sonnet-5-5"]');
  await page.keyboard.press("Escape");
  await find("[data-model-picker]").waitFor({ state: "hidden" });
  await click("[data-new-review-start]");
  await find("[data-new-review-dialog]").waitFor({ state: "hidden" });
  await app.server.service.idle();
  check("A one-off Ask first choice overrides the project without changing its default",
    starts.length === attempts + 1 && starts.at(-1).access === "ask" && app.server.service.projects().data[0].writerAccess === "write");
  const { bridge, server } = app;
  const { length: launches } = bridge.started;
  const thread = bridge.started.at(-1).thread;
  bridge.run(thread);
  const activity = bridge.activity.bind(bridge);
  const run = (await activity(thread)).data.session.activeRun;
  const allowed = [];
  let pending = [];
  const prompt = id => {
    pending = [{ id, kind: "command", run, answerable: true, at: new Date().toISOString(), summary: "git diff", reason: null, questions: [] }];
    bridge.request(thread, 1);
  };
  bridge.activity = async key => {
    const result = await activity(key);
    if (key === thread && result.ok && result.data.session) result.data.session.requests = pending;
    return result;
  };
  bridge.control = async (key, input) => {
    if (key !== thread || input.action !== "approve_once" || pending[0]?.id !== input.request) throw new Error("Unexpected control");
    allowed.push(input.request);
    pending = [];
    bridge.request(thread, 0);
    return { ok: true, data: { ...input, status: "recorded" } };
  };
  prompt("now");
  await server.service.pollAsks();
  await wait("[data-writing-agent] [data-change-agent]");
  await click("[data-writer-activity]");
  await wait("[data-session-approve]");
  check("Ask first leaves the current request waiting", !allowed.length);
  await click('[data-run-approvals="ask"] [data-run-approval-toggle]');
  await wait('[data-run-approvals="auto"]');
  await find("[data-session-approve]").waitFor({ state: "hidden" });
  check("Allow for this run immediately approves the waiting command", allowed.join() === "now");
  await page.keyboard.press("Escape");
  await find("[data-run-approvals]").waitFor({ state: "hidden" });
  prompt("later");
  await server.service.pollAsks();
  check("Auto works with Writer details closed", allowed.join() === "now,later");
  await click("[data-change-agent]");
  await wait("[data-review-settings]");
  await click('[data-run-approvals="auto"] [data-run-approval-toggle]');
  await wait('[data-run-approvals="ask"]');
  prompt("manual");
  await server.service.pollAsks();
  check("Writer settings switches back without replacing the session", allowed.join() === "now,later"
    && starts.length === attempts + 1 && bridge.started.length === launches && bridge.started.at(-1).thread === thread && !bridge.sent.length);
  check("No renderer exceptions", !errors.length, errors);
  report({ attempts: starts });
} catch (error) {
  await shot("failure", "Observed failure").catch(() => {});
  report({ failure: error.message });
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  await app.server.close();
  removeQuietly(dir);
}
